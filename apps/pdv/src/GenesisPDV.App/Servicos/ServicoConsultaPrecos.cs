using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;

namespace GenesisPDV.App.Servicos;

/// <summary>O resultado da consulta de preço (<c>Ctrl+L</c>, PDV 27.1; F3-B26) de um código lido.</summary>
/// <param name="EmbalagemLida">O código lido era de uma embalagem (o DUN do fardo): ela, com o preço dela inteira.</param>
/// <param name="Vende">Ativo e vendável na loja (o inativo aparece, com o aviso, e o <c>Ins</c> o recusa na inclusão).</param>
/// <param name="Recusa">
/// A recusa que a venda daria ao código, fora a do inativo: hoje a do produto com variações (<see cref="GuardaVariacoes"/>,
/// pela chave <c>pdv.recusa_produto_com_variacoes</c>; D44). Nula quando a venda aceita.
/// </param>
/// <param name="EtiquetaLida">O código lido era uma etiqueta de balança (PDV 10.6; F3-B21): o PLU e o valor ou o peso dela.</param>
/// <param name="ExibeEstoque">A chave <c>pdv.exibe_estoque_busca</c> no terminal real (a mesma da coluna da pesquisa F2).</param>
/// <param name="Estoque">O estoque estimado (o da pesquisa F2: o espelho menos as vendas não refletidas e as suspensas).</param>
/// <param name="OutrosComOMesmoCodigo">Quantos outros produtos têm o mesmo código de barras (a consulta mostra o primeiro, como a venda).</param>
public sealed record ConsultaPreco(
    PrecosProduto Precos,
    string CodigoLido,
    EmbalagemExibida? EmbalagemLida,
    bool Vende,
    bool ExibeEstoque,
    decimal? Estoque,
    bool SemSaldoProprio,
    int OutrosComOMesmoCodigo,
    string? Recusa = null,
    EtiquetaLida? EtiquetaLida = null);

/// <summary>
/// A consulta de preço (<c>Ctrl+L</c>, PDV 27.1) e a tabela de preços (<c>Ctrl+P</c>, 27.2) do caixa (Fase 3, F3-B26): só
/// leitura do espelho local, nunca tocam a venda em andamento. Valem na venda, na abertura do caixa (sem caixa aberto) e
/// no modo utilitário, só com o recurso da onda R3 (até a release R3, como as outras telas novas do caixa).
/// A tabela impressa (D100 = F3-Q30 (A): só a lista filtrada, na impressora do caixa, com a confirmação acima de
/// <see cref="RegrasConsultaPreco.LinhasSemConfirmacao"/> linhas) vai pela fila de impressão, com o mesmo texto da tela
/// (<see cref="LayoutTabelaPrecos"/>).
/// </summary>
public sealed class ServicoConsultaPrecos(
    CatalogoLocal catalogo,
    ConsultasPrecoLocal consultas,
    ServicoVenda venda,
    SessaoTerminal sessao,
    IRelogio relogio,
    ServicoImpressao impressao,
    PromocoesLocal promocoes)
{
    /// <summary>O tipo da tabela na fila de impressão (<c>fila_impressao.tipo</c>).</summary>
    public const string DocumentoTabela = "tabela_precos";

    public const string MensagemSemImpressora = "Nenhuma impressora configurada neste caixa: a tabela não foi impressa.";

    public const string MensagemListaVazia = "Nenhum produto neste filtro: nada a imprimir.";

    public DateTimeOffset Agora => relogio.Agora;

    public TimeZoneInfo Fuso => DiaOperacional.ObterFuso(sessao.FusoHorario);

    /// <summary>O recurso da onda R3 (o portão das telas novas do caixa até o F3-B30).</summary>
    public Task<bool> DisponivelAsync(CancellationToken ct = default) => venda.RecursoDaOndaAsync(ct);

    /// <summary>
    /// O produto do código (a mesma resolução da venda, PDV 10.2: o código de barras, o interno ou o numérico; o código de
    /// várias embalagens ou produtos, o primeiro; sem nenhum deles, a etiqueta de balança da loja pelo PLU, passo 3), com os
    /// preços da loja, o estoque estimado (com a chave), a embalagem ou a etiqueta lida e a recusa do produto com variações.
    /// Sem produto, a recusa "Produto não encontrado"; a etiqueta com o DV errado, a "ilegível" da venda.
    /// </summary>
    public async Task<ConsultaPreco> ConsultarAsync(string codigo, CancellationToken ct = default)
    {
        var c = (codigo ?? string.Empty).Trim();
        if (c.Length == 0)
        {
            throw new RegraNegocioException("Bipe ou digite o código do produto.");
        }

        var encontrados = await catalogo.ResolverAsync(c, ct);
        EtiquetaLida? etiqueta = null;
        // PDV 10.2 passo 3 (F3-B21): sem o código exato, a etiqueta de balança, como na venda (o mesmo portão da onda R3).
        if (encontrados.Count == 0 && await venda.LerEtiquetaAsync(c, ct) is { } leitura)
        {
            etiqueta = leitura.Situacao == SituacaoLeitura.Ilegivel ? throw new EtiquetaIlegivelException() : leitura.Etiqueta!;
            encontrados = await catalogo.ResolverPluAsync(etiqueta.Plu, ct) is { } doPlu ? [doPlu] : [];
        }

        if (encontrados.Count == 0)
        {
            throw new RegraNegocioException($"Produto não encontrado: {c}");
        }

        var resolvido = encontrados[0];
        var produto = resolvido.Produto;
        var (categoria, marca, localizacao) = await consultas.DetalhesAsync(produto.Id, ct);
        var precos = RegrasConsultaPreco.De(produto, sessao.Identidade?.LojaId ?? Guid.Empty, sessao.UsaPrecoVolume, categoria, marca, localizacao);
        precos = precos with
        {
            Promocao = ServicoVenda.PromocaoDoProduto(
                produto, await venda.PromocoesDeItemVigentesAsync(ct), precos.PromocionalDoCadastro(relogio.Agora) ?? precos.PrecoBase),
        };
        EmbalagemExibida? embalagem = null;
        if (resolvido.Embalagem is { } lida)
        {
            embalagem = RegrasConsultaPreco.Embalagens([lida], produto.PrecoBase).FirstOrDefault();
        }

        var colunas = await venda.ColunasDaPesquisaAsync(new ProdutoResolvido(produto), ct);
        return new ConsultaPreco(
            precos,
            c,
            embalagem,
            produto.Ativo && produto.Vendavel,
            colunas.Estoque is not null || colunas.SemSaldoProprio,
            colunas.Estoque,
            colunas.SemSaldoProprio,
            encontrados.Select(e => e.Produto.Id).Distinct().Count() - 1,
            resolvido.ExigeVariacao ? GuardaVariacoes.Motivo(resolvido, await venda.RecusaProdutoComVariacoesAsync(ct)) : null,
            etiqueta);
    }

    /// <summary>A foto do produto na consulta (as condições do painel do item; nunca lança por rede ou disco).</summary>
    public Task<FotoItem?> FotoAsync(Guid produtoId, CancellationToken ct = default) => venda.FotoDoProdutoAsync(produtoId, ct);

    /// <summary>
    /// As linhas da tabela de preços pelo filtro, com o texto das colunas que a tela e a impressão usam. Fora da thread da
    /// interface: o catálogo inteiro (dezenas de milhares de linhas) é lido e formatado sem travar a tela.
    /// </summary>
    public async Task<IReadOnlyList<LinhaTabelaPrecos>> TabelaAsync(FiltroTabelaPrecos filtro, CancellationToken ct = default)
    {
        var agora = relogio.Agora;
        var usaPrecoVolume = sessao.UsaPrecoVolume;
        // O pai "Com variações" com variação ativa fica fora da tabela com a chave da recusa ligada (D140 item 12).
        var recusaComVariacoes = await venda.RecusaProdutoComVariacoesAsync(ct);
        // F3-B36: a coluna "Promo." com a promoção de item vigente, só nos produtos que ela atinge.
        var vigentes = await venda.PromocoesDeItemVigentesAsync(ct);
        return await Task.Run(async () =>
        {
            var atingidos = await promocoes.ProdutosAtingidosAsync(vigentes, ct);
            var precos = await consultas.TabelaAsync(filtro, usaPrecoVolume, recusaComVariacoes, ct);
            return (IReadOnlyList<LinhaTabelaPrecos>)precos
                .Select(p => atingidos.TryGetValue(p.ProdutoId, out var categorias)
                    ? p with { Promocao = PromocaoNaPrateleira.De(vigentes, p.ProdutoId, categorias, p.PromocionalDoCadastro(agora) ?? p.PrecoBase) }
                    : p)
                .Select(p => RegrasConsultaPreco.Linha(p, agora))
                .ToList();
        }, ct);
    }

    public Task<IReadOnlyList<OpcaoFiltroPreco>> CategoriasAsync(CancellationToken ct = default) => consultas.CategoriasAsync(ct);

    public Task<IReadOnlyList<OpcaoFiltroPreco>> MarcasAsync(CancellationToken ct = default) => consultas.MarcasAsync(ct);

    /// <summary>
    /// Imprime a lista filtrada (as <paramref name="linhas"/> da tela) na impressora do caixa, pela fila. Devolve o texto
    /// impresso (o mesmo da visualização) e o aviso: sem impressora, <see cref="MensagemSemImpressora"/>; com a falha, a
    /// mensagem dela (a tabela fica na fila como cancelada, fora da nova tentativa: o operador imprime de novo pela tela).
    /// </summary>
    public async Task<(string Texto, string? Aviso)> ImprimirTabelaAsync(
        IReadOnlyList<LinhaTabelaPrecos> linhas, string filtro, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(linhas);
        if (linhas.Count == 0)
        {
            throw new RegraNegocioException(MensagemListaVazia);
        }

        var cabecalho = new CabecalhoCaixa(sessao.NomeLoja, (short)(sessao.Identidade?.NumeroCaixa ?? 0), sessao.Operador?.Nome ?? "-", Fuso);
        var bytes = LayoutTabelaPrecos.Gerar(cabecalho, relogio.Agora, filtro, linhas, impressao.Colunas);
        var aviso = await impressao.ImprimirAsync(
            DocumentoTabela, null, bytes, e => $"Tabela de preços não impressa ({e}).", ct: ct, semImpressora: MensagemSemImpressora, novaTentativa: false);
        return (impressao.Texto(bytes), aviso);
    }
}

/// <summary>
/// A tabela de preços impressa (PDV 27.2; F3-B26), em ESC/POS pelo <see cref="ConstrutorEscPos"/>, na largura do papel
/// (48 colunas no 80 mm): por produto, o código e a descrição numa linha e, abaixo, recuadas, as colunas preenchidas da tela
/// ("UN Varejo 3,50  Loja 3,40  Promo 2,99  Atac 3,20 (12+)  Faixas …  Mix …  Emb …"), quebradas entre as colunas. O texto
/// de cada coluna é o mesmo da tela (<see cref="LinhaTabelaPrecos.Colunas"/>).
/// </summary>
public static class LayoutTabelaPrecos
{
    private const string Recuo = "  ";

    public static byte[] Gerar(CabecalhoCaixa c, DateTimeOffset agora, string filtro, IReadOnlyList<LinhaTabelaPrecos> linhas, int colunas = 48)
    {
        ArgumentNullException.ThrowIfNull(c);
        ArgumentNullException.ThrowIfNull(linhas);
        var p = new ConstrutorEscPos(colunas);
        p.Centro(c.NomeLoja.ToUpperInvariant(), negrito: true);
        p.Centro("TABELA DE PREÇOS", negrito: true);
        p.Linha($"Caixa: {c.NumeroCaixa:00}  Operador: {c.Operador.ToUpperInvariant()}");
        p.Linha($"Emitida em {TimeZoneInfo.ConvertTime(agora, c.Fuso).ToString("dd/MM/yyyy HH:mm", Core.Numeros.NumeroBr.Cultura)}");
        p.Linha($"Filtro: {(string.IsNullOrWhiteSpace(filtro) ? "todos os produtos" : filtro)}");
        p.Linha(linhas.Count == 1 ? "1 produto" : $"{linhas.Count} produtos");
        p.Separador();
        foreach (var l in linhas)
        {
            p.Linha($"{l.Codigo} {l.Descricao}");
            foreach (var linha in Colunas(l.Colunas(), p.Colunas))
            {
                p.Linha(linha);
            }
        }

        p.Separador();
        p.Linha("Preços do cadastro da loja. Na venda vale o menor: atacado, faixas e mix pela quantidade.");
        return p.Cortar().ParaBytes();
    }

    /// <summary>As colunas recuadas, separadas por dois espaços, quebradas entre elas na largura (a maior que a linha fica só).</summary>
    public static IReadOnlyList<string> Colunas(IReadOnlyList<string> partes, int largura)
    {
        ArgumentNullException.ThrowIfNull(partes);
        var linhas = new List<string>();
        var atual = string.Empty;
        foreach (var parte in partes)
        {
            var junto = atual.Length == 0 ? Recuo + parte : $"{atual}  {parte}";
            if (atual.Length > 0 && junto.Length > largura)
            {
                linhas.Add(atual);
                atual = Recuo + parte;
            }
            else
            {
                atual = junto;
            }
        }

        if (atual.Length > 0)
        {
            linhas.Add(atual);
        }

        return linhas;
    }
}
