using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Precos;

namespace GenesisPDV.Core.Vendas;

/// <summary>
/// O orçamento importado na venda (PDV 24.1; Fase 3, F3-B63): <c>vendas.orcamento_id</c> e o que o orçamento dizia do
/// desconto no total. <paramref name="DescontoValor"/> é o desconto no total do orçamento inteiro (em R$, o
/// <c>orcamentos.desconto_valor</c>) e <paramref name="BaseValorTotal"/> a Σ <c>itens_orcamento.valor_total</c> de todos os
/// itens, a base da proporção (README da API › decisão 291: a parcela é o desconto × Σ valor dos itens que ficaram na
/// proporção ÷ a base). <paramref name="Vencido"/>: o orçamento passou da validade na importação, e a venda segue o
/// cadastro, sem os descontos (só o vínculo fica).
/// </summary>
public sealed record VinculoOrcamento(
    Guid OrcamentoId,
    string Codigo,
    decimal DescontoValor,
    decimal BaseValorTotal,
    bool Vencido);

public sealed partial class Venda
{
    /// <summary>O orçamento importado (F3-B63); nulo na venda sem orçamento.</summary>
    public VinculoOrcamento? Orcamento { get; private set; }

    /// <summary>
    /// A venda teve orçamento nesta instância (restaurada com ele ou importado, mesmo removido depois): só então a gravação
    /// espelha as tabelas locais do orçamento (como <see cref="TeveCascosEmprestados"/>).
    /// </summary>
    public bool TeveOrcamento { get; private set; }

    /// <summary><c>vendas.orcamento_id</c>.</summary>
    public Guid? OrcamentoId => Orcamento?.OrcamentoId;

    /// <summary>
    /// A parcela do orçamento no <see cref="DescontoTotal"/> (F3-B63; D258; <c>desconto_total_origem = 'orcamento'</c> quando
    /// o operador não deu desconto no total): o desconto no total do orçamento na proporção do que ficou dele, depois do
    /// crédito dos cascos e antes do desconto do operador no máximo do rateio. Fora do limite do operador; nunca recusa (o
    /// que não couber fica de fora). Gravada na tabela local <c>vendas_orcamento_locais</c>, para a venda relida separar a
    /// parte do operador.
    /// </summary>
    public decimal DescontoOrcamento { get; private set; }

    /// <summary>
    /// Liga a venda ao orçamento (a primeira importação, F3-B63): uma venda tem um orçamento só. Sem itens do orçamento
    /// ainda; quem importa inclui cada item com <see cref="AdicionarItem"/> e o <see cref="DadosItemOrcamento"/> dele.
    /// </summary>
    public void VincularOrcamento(VinculoOrcamento orcamento) => Atomico(() =>
    {
        ArgumentNullException.ThrowIfNull(orcamento);
        ExigirStatus(StatusVenda.EmAndamento, "importar orçamento");
        if (Orcamento is { } atual)
        {
            throw new RegraNegocioException(atual.OrcamentoId == orcamento.OrcamentoId
                ? $"O orçamento {atual.Codigo} já está nesta venda."
                : $"Esta venda já tem o orçamento {atual.Codigo}: finalize ou cancele a venda antes de importar outro.");
        }

        ExigirSemPagamentos("importar orçamento");
        if (orcamento.DescontoValor < 0m || orcamento.BaseValorTotal < 0m)
        {
            throw new ArgumentOutOfRangeException(nameof(orcamento), "Desconto e base do orçamento não são negativos.");
        }

        Orcamento = orcamento;
        TeveOrcamento = true;
        Recalcular(promocoes: ModoPromocoes.Manter);
    });

    /// <summary><c>vendas.observacao</c>: <c>varchar(500)</c>.</summary>
    public const int ObservacaoMaxima = 500;

    /// <summary>
    /// O cliente e as observações do orçamento importado (PDV 24.1: "carrega cliente, … observações"; como a conversão do
    /// ERP, README da API › decisão 291). Na venda ainda sem cliente: a pessoa do orçamento (<paramref name="clienteId"/>,
    /// viva no espelho, com o <paramref name="documento"/> dela na nota quando válido) pelo mesmo caminho do F5 ou, sem
    /// ela, o <paramref name="nome"/> do orçamento como <c>nome_nota</c> (até 60). A <paramref name="observacao"/> entra na
    /// venda que ainda não tem uma (até 500; o motivo da baixa interna, se houver depois, passa por cima, F3-B52). Não muda
    /// valores.
    /// </summary>
    public void AplicarDadosDoOrcamento(Guid? clienteId, string? documento, string? nome, string? observacao, DateTimeOffset agora) => Atomico(() =>
    {
        ExigirStatus(StatusVenda.EmAndamento, "importar orçamento");
        if (ClienteId is null && CpfCnpjNota is null && NomeNota is null)
        {
            if (clienteId is not null)
            {
                IdentificarCliente(documento, null, clienteId, agora);
            }
            else if (!string.IsNullOrWhiteSpace(nome))
            {
                var texto = nome.Trim();
                NomeNota = texto.Length > NomeNotaMaximo ? texto[..NomeNotaMaximo].TrimEnd() : texto;
            }
        }

        if (Observacao is null && !string.IsNullOrWhiteSpace(observacao))
        {
            var texto = observacao.Trim();
            Observacao = texto.Length > ObservacaoMaxima ? texto[..ObservacaoMaxima].TrimEnd() : texto;
        }
    });

    /// <summary>
    /// Tira o orçamento da venda (F3-B63: "remover o orçamento"): cada linha dele sai cancelada pelo mesmo caminho do F4
    /// no item cheio (o casco cobrado junto e o empréstimo em comodato dela também saem; PDV 10.12, 13.1), e a parcela
    /// some. Como o cancelamento de item, o desconto do operador que ficou não pode passar do limite dele
    /// (<paramref name="limiteOperadorPct"/>); quem chama confere a permissão (<c>pdv.venda.cancelar_item</c> ou a
    /// liberação, <paramref name="autorizadoPorId"/>). Devolve o vínculo removido e as linhas canceladas (para a auditoria
    /// e para soltar a reserva); nulo sem orçamento.
    /// </summary>
    public OrcamentoRemovido? RemoverOrcamento(
        Guid operadorId, DateTimeOffset agora, decimal limiteOperadorPct, string? motivo = null, Guid? autorizadoPorId = null) => Atomico(() =>
    {
        ExigirStatus(StatusVenda.EmAndamento, "remover o orçamento");
        if (Orcamento is not { } atual)
        {
            return null;
        }

        ExigirSemPagamentos("remover o orçamento");
        var antes = MedirLimite(null);
        var texto = string.IsNullOrWhiteSpace(motivo) ? MotivoOrcamentoRemovido : motivo.Trim();
        var linhas = _itens.Where(i => !i.Cancelado && i.Orcamento?.OrcamentoId == atual.OrcamentoId).ToList();
        foreach (var item in linhas)
        {
            MarcarCancelado(item, operadorId, agora, texto, autorizadoPorId);
            foreach (var casco in CascosDe(item))
            {
                MarcarCancelado(casco, operadorId, agora, "Item do produto cheio cancelado", autorizadoPorId);
            }

            _cascosEmprestados.RemoveAll(e => e.ItemVendaId == item.Id);
        }

        Orcamento = null;
        Recalcular(promocoes: ModoPromocoes.Agora, limiteConferidoDepois: true);
        ExigirLimiteMantido(antes, null, limiteOperadorPct, "tirar o orçamento");
        return new OrcamentoRemovido(atual, linhas);
    });

    /// <summary>
    /// A venda esvaziada (o último item cancelado, F4; F3-B74; PDV 24.1: "esvaziá-la solta a reserva") sai do orçamento: a
    /// venda continua com o vínculo enquanto tiver item, e sem nenhum o orçamento volta a ficar livre (quem chama solta a
    /// reserva da nuvem ao ver o <see cref="OrcamentoId"/> nulo). O item incluído depois entra pelo cadastro, como numa
    /// venda sem orçamento; importar de novo continua possível.
    /// </summary>
    private void DesvincularOrcamentoDaVendaVazia()
    {
        if (Orcamento is not null && !ItensAtivos.Any())
        {
            Orcamento = null;
        }
    }

    /// <summary>
    /// A importação em que nenhum item do orçamento entrou (F3-B74: os diálogos todos cancelados, ou recusados) sai do
    /// orçamento: sem linha viva dele, o vínculo e a parcela somem (a venda segue com os itens que já tinha). Devolve o
    /// vínculo solto (quem chama solta a reserva da nuvem) ou nulo, sem orçamento ou com linha dele na venda.
    /// </summary>
    public VinculoOrcamento? DesvincularOrcamentoSemItens() => Atomico<VinculoOrcamento?>(() =>
    {
        ExigirStatus(StatusVenda.EmAndamento, "importar orçamento");
        if (Orcamento is not { } atual || ItensAtivos.Any(i => i.Orcamento?.OrcamentoId == atual.OrcamentoId))
        {
            return null;
        }

        Orcamento = null;
        Recalcular(promocoes: ModoPromocoes.Manter);
        return atual;
    });

    /// <summary>O motivo gravado nas linhas do orçamento tirado da venda.</summary>
    public const string MotivoOrcamentoRemovido = "Orçamento removido da venda";

    /// <summary>
    /// O desconto no total do orçamento na proporção do que ficou dele (README da API › decisão 291): o desconto × Σ
    /// (valor_total do item × proporção da quantidade) ÷ Σ valor_total de todos os itens; com tudo o que o orçamento tinha
    /// (ou mais), o desconto inteiro. Zero sem orçamento, com o vencido ou sem desconto.
    /// </summary>
    private decimal DescontoOrcamentoPedido(IEnumerable<ItemVenda> ativos)
    {
        if (Orcamento is not { Vencido: false, DescontoValor: > 0m } orcamento || orcamento.BaseValorTotal <= 0m)
        {
            return 0m;
        }

        // O combo do orçamento (F3-B74) tem uma linha por posição, todas com o vínculo: conta uma vez, pela quantidade de
        // combos (o F4 cancela o combo inteiro).
        var ficou = ativos
            .Where(i => i.Orcamento is { MantemPreco: true })
            .GroupBy(i => i.Kit?.GrupoId ?? i.Id)
            .Select(g => g.First())
            .Sum(i => i.Orcamento!.ValorTotal * i.Orcamento.Proporcao(i.Kit?.Quantidade ?? i.Quantidade));
        return ficou >= orcamento.BaseValorTotal
            ? orcamento.DescontoValor
            : Arredondamento.Arred2(orcamento.DescontoValor * ficou / orcamento.BaseValorTotal);
    }

    /// <summary>
    /// A parte do desconto de cada linha que veio do orçamento (D258), refeita a cada recálculo: o desconto do item do
    /// orçamento na proporção da quantidade, até o líquido mínimo da linha; o do operador fica por cima, no que sobrar.
    /// </summary>
    private void AtualizarDescontosItemOrcamento()
    {
        foreach (var item in _itens.Where(i => !i.Cancelado && (i.Orcamento is not null || i.DescontoItemOrcamento > 0m)))
        {
            var doOperador = item.DescontoNoLimite;
            var minimo = Math.Max(0m, item.ValorBruto - item.DescontoPromocao - Arredondamento.Centavo);
            var novo = item.Orcamento is { MantemPreco: true, DescontoItem: > 0m } o && !item.EhKit
                ? Math.Min(Arredondamento.Arred2(o.DescontoItem * o.Proporcao(item.Quantidade)), minimo)
                : 0m;
            if (novo == item.DescontoItemOrcamento && item.DescontoItem <= minimo)
            {
                continue;
            }

            var cabeOperador = Math.Max(0m, minimo - novo);
            if (doOperador > cabeOperador)
            {
                _avisos.Add(cabeOperador > 0m
                    ? $"Desconto do item {item.Sequencia} ajustado para R$ {NumeroBr.Dinheiro(cabeOperador)}: o valor do item mudou."
                    : $"Desconto do item {item.Sequencia} removido: o valor do item mudou.");
                doOperador = cabeOperador;
            }

            item.DescontoItemOrcamento = novo;
            item.DescontoItem = novo + doOperador;
            if (doOperador == 0m)
            {
                item.DescontoItemPct = null;
                item.TetoDescontoPct = null;
            }
        }
    }

    /// <summary>
    /// O preço da linha com o preço do orçamento (o <c>valorDaLinhaMantida</c> do <c>@genesis/shared</c>, F3-B62; o laço do
    /// <c>rascunho-erp.ts</c>): as unidades até a quantidade do orçamento com o preço dele e as que passarem pelo cadastro
    /// (a regra 11.3 com as quantidades da venda, que já somam as linhas do orçamento), mais o adicional dos complementos por
    /// unidade. O preço de volume que o orçamento tinha e a venda perdeu (o cadastro com as quantidades da venda acima do
    /// cadastro com as do orçamento inteiro, por produto e por grupo: o outro item do mix que saiu, a quantidade reduzida
    /// abaixo da faixa) vai no <c>preco_tabela</c> das unidades do orçamento e conta no limite como a redução do preço
    /// manual; o cadastro que subiu desde o orçamento não.
    /// </summary>
    private void PrecificarLinhaDoOrcamento(
        ItemVenda item, ProdutoRegistrado registrado, Dictionary<Guid, decimal> porProduto, Dictionary<Guid, decimal> porGrupo)
    {
        var orcamento = item.Orcamento!;
        var grupo = registrado.Produto.Precos?.GrupoAtivo;
        decimal Cadastro(decimal produto, decimal? doGrupo) =>
            MotorPreco.Resolver(registrado.Produto, registrado.PromocaoVigente, produto, grupo is null ? null : doGrupo, null, Parametros).Preco;

        var cadastro = Cadastro(porProduto.GetValueOrDefault(item.ProdutoId), grupo is null ? null : porGrupo.GetValueOrDefault(grupo.Id));
        var doOrcamento = Cadastro(
            orcamento.QuantidadeProdutoOrcamento ?? orcamento.Quantidade, orcamento.QuantidadeGrupoOrcamento ?? orcamento.Quantidade);
        var linha = ValorDaLinhaMantida(orcamento.Quantidade, orcamento.PrecoUnitario, item.Quantidade, cadastro, doOrcamento, item.AcrescimoUnitario);
        item.PrecoTabela = linha.PrecoTabela;
        item.PrecoUnitario = linha.PrecoUnitario;
        item.ValorBruto = linha.ValorBruto;
        item.OrigemPreco = OrigemPreco.Orcamento;
        item.QuantidadeReferenciaPreco = null;
        item.GrupoPrecoQuantidadeId = null;
    }

    /// <summary>
    /// A linha com o preço do orçamento, a mesma conta do <c>valorDaLinhaMantida</c> do <c>@genesis/shared</c> (conferida
    /// pelo <c>linha-mantida.vetores.json</c>): com <c>m = min(q, q_orç)</c>, <c>e = q − m</c> e o adicional <c>a</c> por
    /// unidade, <c>valor = m × (p_orç + a) + e × (p_cad + a)</c>; o bruto em 2 casas, o unitário em 4 e o
    /// <c>preco_tabela</c> truncado em 4 com o preço de volume perdido (<c>max(0, p_cad − p_cad_orç)</c>) nas unidades
    /// do orçamento.
    /// </summary>
    public static LinhaMantida ValorDaLinhaMantida(
        decimal quantidadeOrcamento, decimal precoOrcamento, decimal quantidade, decimal precoCadastro, decimal precoCadastroOrcamento,
        decimal acrescimoUnitario = 0m)
    {
        var m = Math.Min(quantidade, quantidadeOrcamento);
        var e = Math.Max(0m, quantidade - m);
        var perda = Math.Max(0m, precoCadastro - precoCadastroOrcamento);
        var valor = (m * (precoOrcamento + acrescimoUnitario)) + (e * (precoCadastro + acrescimoUnitario));
        var unitario = Arredondamento.Arred4(valor / quantidade);
        _ = ValorBrutoValido(quantidade, unitario);
        return new LinhaMantida(Arredondamento.Truncar4((valor + (m * perda)) / quantidade), unitario, Arredondamento.Arred2(valor));
    }
}

/// <summary>A linha com o preço do orçamento (<see cref="Venda.ValorDaLinhaMantida"/>).</summary>
public readonly record struct LinhaMantida(decimal PrecoTabela, decimal PrecoUnitario, decimal ValorBruto);

/// <summary>O orçamento tirado da venda (<see cref="Venda.RemoverOrcamento"/>) e as linhas dele que saíram canceladas.</summary>
public sealed record OrcamentoRemovido(VinculoOrcamento Vinculo, IReadOnlyList<ItemVenda> Linhas)
{
    public Guid OrcamentoId => Vinculo.OrcamentoId;
}
