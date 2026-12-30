using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Templates;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Eventos;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Servicos;

/// <summary>
/// O que o diálogo do "Salvar como orçamento" abre preenchido (PDV 24.2; F3-B73): o nome do cliente da venda (o cadastro ou
/// o nome da nota; vazio sem nenhum, o operador digita), a validade padrão, a observação da venda, o total e os avisos do que
/// se perde (a marca "GELADO", o lote, os cascos).
/// </summary>
public sealed record PreparoOrcamento(string Nome, int DiasValidade, string? Observacao, decimal Total, int Itens, IReadOnlyList<string> Avisos);

/// <summary>O que o operador digitou no diálogo do "Salvar como orçamento".</summary>
public sealed record DadosNovoOrcamento(string Nome, string? Telefone, string? Email, int DiasValidade, string? Observacao);

/// <summary>
/// O orçamento salvo no caixa (F3-B73): o id, o número (nulo = pendente: o evento não voltou no prazo) e o que a tela mostra
/// (o número ou o "número pendente", os avisos do que se perdeu e o da impressão).
/// </summary>
public sealed record OrcamentoSalvo(Guid Id, int? Codigo, string Mensagem);

/// <summary>O orçamento mandado para a impressora (F3-B73): o número ("ORC00321") e o aviso da impressora (nulo = impresso).</summary>
public sealed record OrcamentoImpresso(string Codigo, string? Aviso)
{
    /// <summary>O que a tela mostra: o aviso da impressora, ou "Orçamento ORC… enviado para a impressora.".</summary>
    public string Mensagem => Aviso ?? $"Orçamento {Codigo} enviado para a impressora.";
}

/// <summary>
/// "Salvar como orçamento" no F9 (PDV 24.2; Fase 3, F3-B73; D118 = F3-Q48; D253, D254; README do PDV › decisão 144): com
/// <c>pdv.orcamento.criar</c> no operador, a chave <c>pdv.orcamento_pdv</c>, o recurso da onda R5 e o
/// <c>orcamento.criado_no_caixa</c> v1 aceito, e só com internet (sem conexão, "requer conexão" e a venda segue aberta). A
/// venda vira o conteúdo do orçamento pelo <see cref="OrcamentoDaVenda"/> (as recusas com o motivo e o item); num commit
/// só, a linha local do orçamento (versão 0, criada localmente, o número pendente), o evento no outbox, a auditoria e o
/// encerramento da venda sem venda (o <c>excluido_em</c>, nenhum <c>venda.cancelada</c>). Depois, a fila sobe na hora e o
/// caixa espera o resultado com prazo curto (<see cref="EsperaNumeroOrcamento"/>): com o <c>codigo</c>, grava na linha
/// local e imprime; sem ele, "orçamento salvo, número pendente", e o F9 › Importar mostra o orçamento com o número pendente
/// e o imprime (Ctrl+P) quando o número chegar, sem criar outro.
/// </summary>
public sealed partial class ServicoVenda
{
    public const string MensagemCriarOrcamentoSemPermissao = "Sem a permissão de criar orçamento (pdv.orcamento.criar).";

    public const string MensagemOrcamentoRequerConexao =
        "Salvar como orçamento requer conexão com a nuvem (o número do orçamento vem dela): a venda segue aberta.";

    public const string MensagemNomeOrcamento = "Informe o nome do cliente do orçamento.";

    public const string MensagemOrcamentoSemNumero =
        "Orçamento salvo, número pendente: quando a nuvem responder, imprima pelo F9 (selecione o pendente e tecle Ctrl+P).";

    public const string MensagemNumeroAindaPendente =
        "O número deste orçamento ainda não chegou da nuvem: confira a internet e a fila (Central › Sincronização) e tente de novo.";

    public const string MensagemOrcamentoRecusado =
        "A nuvem recusou este orçamento (Central › Sincronização mostra o motivo): o número só vem se o ERP o aplicar na fila de decisão.";

    public const string MensagemImprimirOrcamentoSemPermissao =
        "Sem a permissão de imprimir orçamento (pdv.orcamento.criar ou pdv.orcamento.importar).";

    /// <summary>A validade padrão do orçamento novo, em dias (o <c>DIAS_VALIDADE_ORCAMENTO_PADRAO</c> do shared).</summary>
    public const int DiasValidadeOrcamentoPadrao = 15;

    /// <summary>A validade máxima (o <c>dias_validade</c> do contrato vai de 0 a 365).</summary>
    public const int DiasValidadeOrcamentoMaximo = 365;

    /// <summary>
    /// O prazo curto de espera pelo número do orçamento depois do commit (F3-B73; README › decisão 144): a fila sobe na hora e
    /// o caixa confere o resultado do evento até este prazo; passou, o número fica pendente (os testes encurtam).
    /// </summary>
    public TimeSpan EsperaNumeroOrcamento { get; set; } = TimeSpan.FromSeconds(8);

    private static readonly TimeSpan IntervaloNumeroOrcamento = TimeSpan.FromMilliseconds(250);

    /// <summary>
    /// Confere tudo antes do diálogo (a permissão, a chave, o recurso, a conexão e as recusas da venda) e devolve o que ele
    /// abre preenchido. Nada é gravado.
    /// </summary>
    public async Task<PreparoOrcamento> PrepararOrcamentoAsync(CancellationToken ct = default)
    {
        var venda = await ConferirCriarOrcamentoAsync(ct);
        var conteudo = OrcamentoDaVenda.Montar(venda, await UnidadesDosKitsAsync(venda, ct));
        var nome = venda.ClienteId is { } cliente && await consultas.ClienteAsync(cliente, ct) is { } c ? c.Nome : venda.NomeNota;
        return new PreparoOrcamento(
            nome?.Trim() ?? string.Empty, DiasValidadeOrcamentoPadrao, venda.Observacao, conteudo.Total, conteudo.Itens.Count, conteudo.Avisos);
    }

    /// <summary>Salva a venda da tela como orçamento (a ordem está no resumo da classe).</summary>
    public async Task<OrcamentoSalvo> SalvarComoOrcamentoAsync(DadosNovoOrcamento dados, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(dados);
        var venda = await ConferirCriarOrcamentoAsync(ct);
        var nome = Texto(dados.Nome, 150) ?? throw new RegraNegocioException(MensagemNomeOrcamento);
        if (dados.DiasValidade is < 0 or > DiasValidadeOrcamentoMaximo)
        {
            throw new RegraNegocioException($"Validade do orçamento de 0 a {DiasValidadeOrcamentoMaximo} dias.");
        }

        var conteudo = OrcamentoDaVenda.Montar(venda, await UnidadesDosKitsAsync(venda, ct));
        var identidade = sessao.Identidade ?? throw new RegraNegocioException("Terminal sem identidade: ative o caixa antes de salvar orçamento.");
        var agora = relogio.Agora;
        var orcamento = new NovoOrcamento(
            IdGerador.Novo(), identidade.LojaId, conteudo.PessoaId, nome, Texto(dados.Email, 254), Texto(dados.Telefone, 20), Hoje,
            (short)dados.DiasValidade, conteudo.VendedorId, conteudo.DescontoValor > 0m ? "valor" : null, conteudo.DescontoValor, null,
            conteudo.SubtotalBruto, conteudo.Total, null, Texto(dados.Observacao, 2000), identidade.TerminalId, conteudo.Itens);
        var evento = FabricaEventos.OrcamentoCriadoNoCaixa(
            orcamento, IdGerador.Novo(), Operador.Id, agora, sessao.SessaoCaixaId, await pessoasLocais.EhLocalAsync(orcamento.PessoaId, ct));
        var auditoria = new RegistroAuditoria(
            "criar", Operador.Id, "orcamentos", orcamento.Id,
            $"Venda {venda.NumeroExibicao} salva como orçamento para {nome} (R$ {NumeroBr.Dinheiro(orcamento.Total)}, {orcamento.Itens.Count} itens, "
            + $"válido até {orcamento.ValidoAte:dd/MM/yyyy}); a venda foi encerrada sem venda",
            Localizacao: LocalizacaoOrcamento);
        try
        {
            await repositorio.EncerrarComoOrcamentoAsync(venda, orcamento, evento, auditoria, ct);
        }
        catch
        {
            await VoltarAoGravadoAsync(Atual?.PromocoesEmVigor);
            throw;
        }

        Atual = null;
        _semEstoqueLiberados.Clear();
        AvisoEstoque = null;
        LimparAvisoLote();
        log.LogInformation("Venda {Numero} salva como orçamento {Orcamento} (R$ {Total})", venda.NumeroExibicao, orcamento.Id, orcamento.Total);

        var codigo = await EsperarNumeroOrcamentoAsync(orcamento.Id, ct);
        var partes = new List<string>();
        if (codigo is { } numero)
        {
            partes.Add($"Orçamento {CodigoOrcamento(numero)} salvo (R$ {NumeroBr.Dinheiro(orcamento.Total)}, válido até {orcamento.ValidoAte:dd/MM/yyyy}).");
            if ((await ImprimirOrcamentoAsync(orcamento.Id, ct)).Aviso is { } avisoImpressao)
            {
                partes.Add(avisoImpressao);
            }
        }
        else
        {
            partes.Add(MensagemOrcamentoSemNumero);
        }

        partes.AddRange(conteudo.Avisos);
        return new OrcamentoSalvo(orcamento.Id, codigo, string.Join(" ", partes));
    }

    /// <summary>A localização da auditoria do orçamento salvo no caixa (o ERP filtra por ela).</summary>
    public const string LocalizacaoOrcamento = "PDV › Orçamento";

    /// <summary>
    /// Imprime um orçamento aberto do espelho da loja pelo id (o Ctrl+P do F9 e o salvar com o número no prazo): o salvo
    /// neste caixa, quando o número chegou, ou qualquer outro da lista (o do ERP, o de outro caixa). O layout simples da
    /// térmica ou o template de orçamento da loja convertido em texto (F3-B76, <see cref="ConteudoOrcamentoAsync"/>), pela
    /// fila de impressão. Exige
    /// <c>pdv.orcamento.criar</c> ou <c>pdv.orcamento.importar</c> no operador (o orçamento leva o telefone do cliente e os
    /// preços negociados); recusa com o número ainda pendente (ou o evento recusado pela nuvem). Devolve o número e o aviso
    /// da impressora.
    /// </summary>
    public async Task<OrcamentoImpresso> ImprimirOrcamentoAsync(Guid orcamentoId, CancellationToken ct = default)
    {
        if (!Operador.Tem(PermissoesPdv.OrcamentoCriar) && !Operador.Tem(PermissoesPdv.OrcamentoImportar))
        {
            throw new RegraNegocioException(MensagemImprimirOrcamentoSemPermissao);
        }

        if (await consultas.NumeroDoOrcamentoCriadoAsync(orcamentoId, ct) is not { } numero)
        {
            var recusado = (await consultas.OrcamentosCriadosRecusadosAsync([orcamentoId], ct)).ContainsKey(orcamentoId);
            throw new RegraNegocioException(recusado ? MensagemOrcamentoRecusado : MensagemNumeroAindaPendente);
        }

        var local = await consultas.OrcamentoPorIdAsync(orcamentoId, ct) ?? throw new RegraNegocioException("Orçamento não encontrado neste caixa.");
        var o = local.Orcamento;
        var dados = new DadosOrcamentoImpresso(
            sessao.NomeLoja, CodigoOrcamento(numero), o.Data, o.Data.AddDays(o.DiasValidade), o.Nome, o.Telefone,
            [.. local.Itens.Select(i => new ItemOrcamentoImpresso(i.Quantidade, i.Unidade, i.Descricao, i.PrecoUnitario, i.ValorTotal))],
            o.SubtotalBruto, o.SubtotalBruto - o.Total, o.Total, o.Observacoes, sessao.Operador?.Nome ?? string.Empty);
        var conteudo = await ConteudoOrcamentoAsync(local, numero, dados, ct);
        var aviso = await impressao.ImprimirAsync(LayoutOrcamento.TipoDocumento, orcamentoId, conteudo,
            e => $"Orçamento {dados.Codigo} não impresso ({e}): ficou na fila (F7).", ct: ct,
            semImpressora: $"Sem impressora configurada: anote o número {dados.Codigo} para o cliente.");
        return new OrcamentoImpresso(dados.Codigo, aviso);
    }

    /// <summary>
    /// O orçamento na térmica (F3-B76; README › decisão 148): pelo template <c>orcamento_logado</c> da loja no espelho (o
    /// padrão da loja, senão o de todas), convertido em texto com os valores do orçamento (<see cref="TemplateTermico"/>) e
    /// com o fim fixo do caixa (o <c>Code128</c> do número e o "Documento não fiscal"). Sem template, com o padrão de fábrica
    /// (nunca editado pela loja, mais pobre que o layout simples), com o template que não deu nenhum bloco ou com qualquer
    /// falha da conversão (registrada no log), o layout simples de sempre: o orçamento nunca deixa de sair por causa do
    /// template.
    /// </summary>
    private async Task<byte[]> ConteudoOrcamentoAsync(OrcamentoLocal local, int numero, DadosOrcamentoImpresso simples, CancellationToken ct)
    {
        var o = local.Orcamento;
        try
        {
            var template = await consultas.TemplateOrcamentoAsync(o.LojaId, ct);
            if (template is not null && !TemplateTermico.EhPadraoDeFabrica(template))
            {
                var extra = await consultas.DadosTemplateOrcamentoAsync(o.LojaId, local, ct);
                var valores = ValoresTemplateOrcamento.Montar(
                    new OrcamentoTemplate(
                        numero, o.Data, o.ValidoAte, extra.VendedorNome, o.Nome, extra.PessoaDocumento, o.Telefone, o.Email,
                        o.Observacoes, o.CondicoesPagamento, o.SubtotalBruto, o.DescontoValor, o.Total,
                        [.. local.Itens.Select(i => new ItemOrcamentoTemplate(
                            extra.CodigosProduto.TryGetValue(i.ProdutoId, out var codigo) ? codigo : null, i.Descricao, i.Quantidade, i.Unidade,
                            i.PrecoUnitario, i.DescontoItem, i.ValorTotal))]),
                    extra.ValoresBase);
                var blocos = TemplateTermico.Renderizar(TemplateTermico.Blocos(template), valores.Valores, valores.Itens);
                if (blocos.Count > 0)
                {
                    return LayoutOrcamento.ImprimirTemplate(blocos, simples.Codigo, impressao.Colunas);
                }
            }
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogWarning(e, "Template de orçamento da loja não convertido: o orçamento {Codigo} sai no layout simples", simples.Codigo);
        }

        return LayoutOrcamento.Imprimir(simples, impressao.Colunas);
    }

    /// <summary>
    /// A unidade do cadastro de cada produto kit dos combos da venda (o <c>itens_orcamento.unidade</c> da linha do combo,
    /// como o orçamento feito no ERP); o kit fora do catálogo local fica com "UN".
    /// </summary>
    private async Task<Func<Guid, string?>> UnidadesDosKitsAsync(Venda venda, CancellationToken ct)
    {
        var unidades = new Dictionary<Guid, string?>();
        foreach (var kit in venda.ItensAtivos.Where(i => i.Kit is not null).Select(i => i.Kit!.ProdutoId).Distinct())
        {
            unidades[kit] = (await catalogo.ObterAsync(kit, ct))?.Unidade;
        }

        return id => unidades.GetValueOrDefault(id);
    }

    /// <summary>
    /// A fila sobe na hora (SYNC 18) e o caixa espera o resultado do <c>orcamento.criado_no_caixa</c> até o prazo curto; nulo
    /// sem o número no prazo (a internet caiu, há eventos na frente, a nuvem recusou: a Central mostra o evento).
    /// </summary>
    private async Task<int?> EsperarNumeroOrcamentoAsync(Guid orcamentoId, CancellationToken ct)
    {
        try
        {
            await sincronizacao.AcordarAsync(ct);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogWarning(e, "Fila não acordou depois do orçamento salvo: o número fica pendente");
        }

        var limite = relogio.Agora + EsperaNumeroOrcamento;
        while (true)
        {
            if (await consultas.NumeroDoOrcamentoCriadoAsync(orcamentoId, ct) is { } codigo)
            {
                return codigo;
            }

            if (relogio.Agora >= limite || EsperaNumeroOrcamento <= TimeSpan.Zero)
            {
                return null;
            }

            await Task.Delay(IntervaloNumeroOrcamento, ct);
        }
    }

    /// <summary>
    /// A guarda comum do preparo e do salvar: a venda da tela e os portões (a permissão, a chave, o recurso, a conexão). A
    /// sessão da venda não pesa (a venda não sobe; o repositório só recusa a de uma sessão já fechada).
    /// </summary>
    private async Task<Venda> ConferirCriarOrcamentoAsync(CancellationToken ct)
    {
        var venda = Atual is { Aberta: true } aberta ? aberta : throw new RegraNegocioException("Não há venda em andamento para salvar como orçamento.");
        if (!Operador.Tem(PermissoesPdv.OrcamentoCriar))
        {
            throw new RegraNegocioException(MensagemCriarOrcamentoSemPermissao);
        }

        if (!await RecursoOrcamentoAsync(ct) || !await repositorioCaixa.TipoAceitoAsync("orcamento.criado_no_caixa", 1, ct))
        {
            throw new RegraNegocioException(MensagemOrcamentoIndisponivel);
        }

        if (!await OrcamentoNaLojaAsync(ct))
        {
            throw new RegraNegocioException(MensagemOrcamentoDesligado);
        }

        if (!sincronizacao.Situacao.Online)
        {
            throw new RegraNegocioException(MensagemOrcamentoRequerConexao);
        }

        return venda;
    }

    /// <summary>O texto do diálogo sem as pontas, cortado no tamanho do contrato; nulo quando vazio.</summary>
    private static string? Texto(string? texto, int tamanho)
    {
        var limpo = texto?.Trim();
        return string.IsNullOrEmpty(limpo) ? null : limpo.Length <= tamanho ? limpo : limpo[..tamanho].TrimEnd();
    }
}
