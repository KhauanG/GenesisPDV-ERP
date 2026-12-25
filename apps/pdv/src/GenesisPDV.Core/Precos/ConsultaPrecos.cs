using System.Globalization;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Produtos;

namespace GenesisPDV.Core.Precos;

/// <summary>
/// Um trecho de quantidade com o preço de faixa que a venda cobra nele, como a consulta mostra ("12+: 4,20"; "6 a 11:
/// 4,50"; "acima de 11: 4,60"). <see cref="InicioExclusivo"/>/<see cref="FimExclusivo"/>: o trecho começa logo depois do
/// início (ou termina logo antes do fim), quando a faixa geral foi cortada por uma da loja numa quantidade fracionada.
/// </summary>
public sealed record FaixaExibida(
    decimal QuantidadeInicial, decimal? QuantidadeFinal, decimal Preco, bool InicioExclusivo = false, bool FimExclusivo = false)
{
    public string Texto
    {
        get
        {
            var inicio = InicioExclusivo ? $"acima de {Qtd(QuantidadeInicial)}" : Qtd(QuantidadeInicial);
            var trecho = (QuantidadeFinal, InicioExclusivo, FimExclusivo) switch
            {
                (null, false, _) => $"{inicio}+",
                (null, true, _) => inicio,
                ({ } final, false, false) => $"{inicio} a {Qtd(final)}",
                ({ } final, false, true) => $"{inicio} a menos de {Qtd(final)}",
                ({ } final, true, false) => $"{inicio} até {Qtd(final)}",
                ({ } final, true, true) => $"{inicio} e abaixo de {Qtd(final)}",
            };
            return $"{trecho}: {NumeroBr.Preco(Preco)}";
        }
    }

    /// <summary>A quantidade sem zeros à direita ("12", "0,5").</summary>
    public static string Qtd(decimal q) => q.ToString("0.###", NumeroBr.Cultura);
}

/// <summary>
/// Uma embalagem do produto (<c>produtos_codigos_barras</c> com fator ≠ 1 ou preço próprio; PDV 10.2): o preço da
/// embalagem inteira — o próprio, ou o fator × o varejo da loja, a mesma conta da pesquisa F2 e da inclusão sem preço próprio.
/// </summary>
public sealed record EmbalagemExibida(string Sigla, decimal Fator, decimal Preco, bool PrecoProprio)
{
    public string Texto => $"{Sigla} {FaixaExibida.Qtd(Fator)}: {NumeroBr.Dinheiro(Preco)}";
}

/// <summary>
/// Os preços de um produto na loja do terminal como a consulta de preço (<c>Ctrl+L</c>, PDV 27.1) e a tabela de preços
/// (<c>Ctrl+P</c>, 27.2) mostram (Fase 3, F3-B26). Só leitura: nada aqui decide o preço de uma venda (o
/// <see cref="MotorPreco"/> decide, pelo menor candidato da 11.3); estas são as colunas do cadastro da loja que entram nele.
/// </summary>
/// <param name="Varejo"><c>produtos.preco_venda</c> (o preço geral).</param>
/// <param name="PrecoLoja"><c>produtos_lojas.preco_venda</c> da loja do terminal; nulo = vale o geral.</param>
/// <param name="Promocional">O <c>preco_promocional</c> do cadastro (&gt; 0), com a vigência; a promoção do motor vem em <see cref="Promocao"/>.</param>
/// <param name="Faixas">As faixas do produto que valem na loja (a da loja sobre a geral), vazias sem <c>pdv.usa_preco_volume</c>.</param>
/// <param name="Mix">O grupo de preço por quantidade ativo do produto (o nome), ou nulo.</param>
/// <param name="FaixasMix">As faixas do grupo no modo "grupo" (vazias no modo "produto" e sem <c>pdv.usa_preco_volume</c>).</param>
public sealed record PrecosProduto(
    Guid ProdutoId,
    int Codigo,
    string? CodigoInterno,
    string Descricao,
    string Unidade,
    decimal Varejo,
    decimal? PrecoLoja,
    decimal? Promocional,
    DateTimeOffset? PromocaoInicio,
    DateTimeOffset? PromocaoFim,
    decimal? Atacado,
    decimal? QtdMinimaAtacado,
    IReadOnlyList<FaixaExibida> Faixas,
    string? Mix,
    ModoPrecoGrupo? ModoMix,
    IReadOnlyList<FaixaExibida> FaixasMix,
    IReadOnlyList<EmbalagemExibida> Embalagens,
    string? Categoria = null,
    string? Marca = null,
    string? Localizacao = null)
{
    /// <summary>As promoções do cadastro de promoções que valem agora (F3-B36); nulo sem nenhuma ou com <c>pdv.promocoes</c> desligada.</summary>
    public PromocaoNaPrateleira? Promocao { get; init; }

    /// <summary>O varejo que vale na loja: o da loja, ou o geral (<see cref="ProdutoVenda.PrecoBase"/>).</summary>
    public decimal PrecoBase => PrecoLoja ?? Varejo;

    /// <summary>O código que o caixa mostra: o interno, ou o numérico.</summary>
    public string CodigoExibido => string.IsNullOrWhiteSpace(CodigoInterno) ? Codigo.ToString(CultureInfo.InvariantCulture) : CodigoInterno.Trim();

    /// <summary>O promocional do cadastro dentro da vigência agora (vazia = sempre), como a <see cref="TabelaPreco.PromocaoVigenteEm"/>.</summary>
    public bool PromocaoVigenteEm(DateTimeOffset instante) =>
        Promocional is > 0m
        && (PromocaoInicio is not { } inicio || instante >= inicio)
        && (PromocaoFim is not { } fim || instante <= fim);

    /// <summary>
    /// O promocional que a venda cobraria agora em uma unidade (a mesma regra da coluna da pesquisa F2): o da tabela de
    /// preços. É o preço com a <see cref="Promocao"/> ou, sem ela, o promocional do cadastro vigente e menor que o varejo da
    /// loja. Nulo fora disso.
    /// </summary>
    public decimal? PromocionalVigente(DateTimeOffset instante) => Promocao?.Preco ?? PromocionalDoCadastro(instante);

    /// <summary>O promocional do cadastro do produto, vigente e menor que o varejo da loja.</summary>
    public decimal? PromocionalDoCadastro(DateTimeOffset instante) =>
        PromocaoVigenteEm(instante) && Promocional < PrecoBase ? Promocional : null;
}

/// <summary>
/// As regras da consulta de preço e da tabela de preços (PDV 27.1, 27.2; Fase 3, F3-B26): montar os
/// <see cref="PrecosProduto"/> do produto do catálogo e os textos das colunas, que a tela e a impressão usam iguais (o
/// critério do bloco: "a lista impressa confere com a tela").
/// </summary>
public static class RegrasConsultaPreco
{
    /// <summary>A partir de quantas linhas a impressão da tabela pede a confirmação (D100 = F3-Q30 (A)).</summary>
    public const int LinhasSemConfirmacao = 200;

    /// <summary>
    /// As faixas que valem na loja como a venda as aplica: os trechos de quantidade em que o <see cref="MotorPreco.Faixa"/>
    /// escolhe cada faixa (a da loja prevalece sobre a geral só nas quantidades que ela cobre; acima do fim dela, a geral
    /// volta a valer). Com a geral "6+: 4,60" e a da loja "6 a 11: 4,50", sai "6 a 11: 4,50; 12+: 4,60", porque na venda
    /// de 12 a geral é que vale.
    /// </summary>
    /// <param name="quantidadeInteira">
    /// A quantidade que a venda compara com as faixas é sempre inteira (o produto que não fraciona, fora da balança e fora
    /// da soma de um mix): o trecho cortado vira o inteiro seguinte ("12+" em vez de "acima de 11"). Falso, o corte aparece
    /// como é ("acima de 11", "1 a menos de 6").
    /// </param>
    public static IReadOnlyList<FaixaExibida> FaixasDaLoja(IEnumerable<FaixaPreco>? faixas, Guid lojaId, bool quantidadeInteira = false)
    {
        // Só as que a venda pode escolher nesta loja (as de outra loja nunca entram no MotorPreco.Faixa).
        var lista = (faixas ?? []).Where(f => f.LojaId is null || f.LojaId == lojaId).ToList();
        if (lista.Count == 0)
        {
            return [];
        }

        // A escolha do motor só muda num início (inclusivo) ou logo depois de um fim: avaliada em cada ponto e em cada
        // intervalo aberto entre dois pontos (pelo meio dele; depois do último, no último + 1), ela é a mesma no trecho todo.
        var pontos = lista.Select(f => f.QuantidadeInicial)
            .Concat(lista.Where(f => f.QuantidadeFinal is not null).Select(f => f.QuantidadeFinal!.Value))
            .Distinct()
            .Order()
            .ToList();
        var pedacos = new List<(decimal Inicio, bool InicioExclusivo, decimal? Fim, bool FimExclusivo, FaixaPreco? Faixa)>();
        for (var i = 0; i < pontos.Count; i++)
        {
            var ponto = pontos[i];
            pedacos.Add((ponto, false, ponto, false, MotorPreco.Faixa(lista, ponto, lojaId)));
            decimal? proximo = i + 1 < pontos.Count ? pontos[i + 1] : null;
            var meio = proximo is { } p ? (ponto + p) / 2m : ponto + 1m;
            pedacos.Add((ponto, true, proximo, proximo is not null, MotorPreco.Faixa(lista, meio, lojaId)));
        }

        // Os pedaços seguidos da mesma faixa formam um trecho.
        var trechos = new List<FaixaExibida>();
        var inicio = 0;
        for (var i = 1; i <= pedacos.Count; i++)
        {
            if (i < pedacos.Count && ReferenceEquals(pedacos[i].Faixa, pedacos[inicio].Faixa))
            {
                continue;
            }

            if (pedacos[inicio].Faixa is { } faixa)
            {
                var (de, ultimo) = (pedacos[inicio], pedacos[i - 1]);
                var trecho = new FaixaExibida(de.Inicio, ultimo.Fim, faixa.Preco, de.InicioExclusivo, ultimo.FimExclusivo);
                if ((quantidadeInteira ? Inteira(trecho) : trecho) is { } exibida)
                {
                    trechos.Add(exibida);
                }
            }

            inicio = i;
        }

        return trechos;
    }

    /// <summary>
    /// A quantidade que a venda compara com as faixas do próprio produto é sempre inteira: o produto não fraciona, não usa
    /// a balança (a etiqueta põe o peso no item) e não está num mix do modo "produto" (que compara a soma do grupo, onde
    /// pode haver membro fracionado).
    /// </summary>
    public static bool QuantidadeInteira(bool fracionavel, string balancaTipo, ModoPrecoGrupo? modoMix) =>
        !fracionavel && balancaTipo == TipoBalancaProduto.NaoUsa && modoMix != ModoPrecoGrupo.Produto;

    /// <summary>O trecho só com as quantidades inteiras dele (nulo quando não sobra nenhuma).</summary>
    private static FaixaExibida? Inteira(FaixaExibida t)
    {
        var de = t.InicioExclusivo ? decimal.Floor(t.QuantidadeInicial) + 1m : decimal.Ceiling(t.QuantidadeInicial);
        decimal? ate = t.QuantidadeFinal is not { } fim ? null : t.FimExclusivo ? decimal.Ceiling(fim) - 1m : decimal.Floor(fim);
        // A quantidade da venda é maior que zero (o MotorPreco.Faixa não escolhe faixa no zero).
        de = Math.Max(de, 1m);
        return ate is { } a && a < de ? null : new FaixaExibida(de, ate, t.Preco);
    }

    /// <summary>
    /// Os preços do produto do catálogo (o mesmo <see cref="ProdutoVenda"/> da venda, com a <see cref="TabelaPreco"/> da loja
    /// do terminal). <paramref name="usaPrecoVolume"/> (<c>pdv.usa_preco_volume</c>): sem ele, a venda não usa as faixas do
    /// produto nem as do mix, e a consulta não as mostra.
    /// </summary>
    public static PrecosProduto De(
        ProdutoVenda produto, Guid lojaId, bool usaPrecoVolume, string? categoria = null, string? marca = null, string? localizacao = null)
    {
        ArgumentNullException.ThrowIfNull(produto);
        var t = produto.Precos ?? new TabelaPreco();
        var grupo = t.GrupoAtivo;
        return new PrecosProduto(
            produto.Id,
            produto.Codigo ?? 0,
            produto.CodigoInterno,
            produto.Descricao,
            produto.Unidade,
            produto.PrecoVenda,
            t.PrecoVendaLoja,
            t.PrecoPromocional is > 0m ? t.PrecoPromocional : null,
            t.PromocaoInicio,
            t.PromocaoFim,
            t.PrecoAtacado is > 0m ? t.PrecoAtacado : null,
            t.PrecoAtacado is > 0m ? t.QtdMinimaAtacado : null,
            usaPrecoVolume ? FaixasDaLoja(t.Faixas, lojaId, QuantidadeInteira(produto.Fracionavel, produto.BalancaTipo, grupo?.Modo)) : [],
            grupo?.Nome,
            grupo?.Modo,
            usaPrecoVolume && grupo is { Modo: ModoPrecoGrupo.Grupo } ? FaixasDaLoja(grupo.Faixas, lojaId) : [],
            Embalagens(t.Embalagens, produto.PrecoBase),
            categoria,
            marca,
            localizacao);
    }

    /// <summary>As embalagens com o preço da embalagem inteira, por fator.</summary>
    public static IReadOnlyList<EmbalagemExibida> Embalagens(IEnumerable<EmbalagemPreco>? embalagens, decimal precoBase) =>
        (embalagens ?? [])
            .Where(e => e.Fator > 0m)
            .Select(e => new EmbalagemExibida(
                string.IsNullOrWhiteSpace(e.Sigla) ? "EMB" : e.Sigla.Trim(),
                e.Fator,
                e.Preco ?? Arredondamento.Arred2(precoBase * e.Fator),
                e.Preco is not null))
            .OrderBy(e => e.Fator)
            .ThenBy(e => e.Sigla, StringComparer.Ordinal)
            .ToList();

    /// <summary>"4,20 (12+)": o atacado com a quantidade mínima; vazio sem atacado.</summary>
    public static string TextoAtacado(PrecosProduto p)
    {
        ArgumentNullException.ThrowIfNull(p);
        return p.Atacado is not { } atacado
            ? string.Empty
            : p.QtdMinimaAtacado is { } minimo ? $"{NumeroBr.Preco(atacado)} ({FaixaExibida.Qtd(minimo)}+)" : NumeroBr.Preco(atacado);
    }

    /// <summary>"6+: 4,50; 12+: 4,20"; vazio sem faixas.</summary>
    public static string TextoFaixas(IReadOnlyList<FaixaExibida> faixas) =>
        string.Join("; ", (faixas ?? []).Select(f => f.Texto));

    /// <summary>"CERVEJAS 12+: 4,00" (modo grupo) ou "CERVEJAS (soma do grupo)" (modo produto); vazio sem mix.</summary>
    public static string TextoMix(PrecosProduto p)
    {
        ArgumentNullException.ThrowIfNull(p);
        if (p.Mix is not { } nome)
        {
            return string.Empty;
        }

        return p.ModoMix == ModoPrecoGrupo.Produto
            ? $"{nome} (soma do grupo)"
            : p.FaixasMix.Count == 0 ? nome : $"{nome} {TextoFaixas(p.FaixasMix)}";
    }

    /// <summary>"CX 12: 50,00; FD 6: 26,40"; vazio sem embalagens.</summary>
    public static string TextoEmbalagens(PrecosProduto p)
    {
        ArgumentNullException.ThrowIfNull(p);
        return string.Join("; ", p.Embalagens.Select(e => e.Texto));
    }

    /// <summary>
    /// A vigência do promocional do cadastro, no fuso da loja: "sem prazo", "a partir de 05/12/2026 08:00", "até 10/12/2026
    /// 23:59" ou "de … a …", e a situação de agora ("vigente", "ainda não começou", "encerrada").
    /// </summary>
    public static string TextoVigencia(PrecosProduto p, DateTimeOffset agora, TimeZoneInfo fuso)
    {
        ArgumentNullException.ThrowIfNull(p);
        ArgumentNullException.ThrowIfNull(fuso);
        string Data(DateTimeOffset d) => TimeZoneInfo.ConvertTime(d, fuso).ToString("dd/MM/yyyy HH:mm", NumeroBr.Cultura);
        var prazo = (p.PromocaoInicio, p.PromocaoFim) switch
        {
            (null, null) => "sem prazo",
            ({ } i, null) => $"a partir de {Data(i)}",
            (null, { } f) => $"até {Data(f)}",
            ({ } i, { } f) => $"de {Data(i)} a {Data(f)}",
        };
        var situacao = p.PromocaoVigenteEm(agora)
            ? p.Promocional < p.PrecoBase ? "vigente" : "vigente, mas não menor que o varejo"
            : p.PromocaoInicio is { } inicio && agora < inicio ? "ainda não começou" : "encerrada";
        return $"{prazo} ({situacao})";
    }

    /// <summary>
    /// As colunas da tabela de preços (PDV 27.2) de uma linha, na ordem da tela: o texto de cada uma é o mesmo na tela e na
    /// impressão (<see cref="LinhaTabelaPrecos"/>).
    /// </summary>
    public static LinhaTabelaPrecos Linha(PrecosProduto p, DateTimeOffset agora)
    {
        ArgumentNullException.ThrowIfNull(p);
        return new LinhaTabelaPrecos(
            p,
            p.CodigoExibido,
            p.Descricao,
            p.Unidade,
            NumeroBr.Preco(p.Varejo),
            p.PrecoLoja is { } loja ? NumeroBr.Preco(loja) : string.Empty,
            p.PromocionalVigente(agora) is { } promocional ? NumeroBr.Preco(promocional) : string.Empty,
            TextoAtacado(p),
            TextoFaixas(p.Faixas),
            TextoMix(p),
            TextoEmbalagens(p));
    }
}

/// <summary>
/// Uma linha da tabela de preços (PDV 27.2; F3-B26) com o texto de cada coluna: varejo, loja, promocional vigente,
/// atacado, faixas, mix e embalagens (vazias quando não há).
/// </summary>
public sealed record LinhaTabelaPrecos(
    PrecosProduto Precos,
    string Codigo,
    string Descricao,
    string Unidade,
    string Varejo,
    string Loja,
    string Promocional,
    string Atacado,
    string Faixas,
    string Mix,
    string Embalagens)
{
    /// <summary>
    /// Os pedaços "Rótulo valor" das colunas preenchidas depois da descrição, na ordem da tela (a impressão em 48 colunas
    /// os quebra em linhas; <c>LayoutTabelaPrecos</c>).
    /// </summary>
    public IReadOnlyList<string> Colunas()
    {
        var partes = new List<string> { $"{Unidade} Varejo {Varejo}" };
        void Se(string rotulo, string valor)
        {
            if (!string.IsNullOrEmpty(valor))
            {
                partes.Add($"{rotulo} {valor}");
            }
        }

        Se("Loja", Loja);
        Se("Promo", Promocional);
        Se("Atac", Atacado);
        Se("Faixas", Faixas);
        Se("Mix", Mix);
        Se("Emb", Embalagens);
        return partes;
    }
}
