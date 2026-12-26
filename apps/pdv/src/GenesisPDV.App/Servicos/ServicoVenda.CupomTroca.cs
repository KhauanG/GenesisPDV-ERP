using System.Text.Json.Nodes;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Servicos;

/// <summary>
/// O cupom de troca e o comprovante da troca (PDV 19.3; Fase 3, F3-B49; D95 = F3-Q24 (A); README do PDV › decisão 135). O
/// cupom (sem preços, com o Code128 do <c>CT…</c> que o Ctrl+T lê para achar a venda e o "Válido para troca até" = o dia
/// da venda + <c>pdv.dias_validade_cupom_troca</c>) sai a pedido: Ctrl+Shift+T logo após a venda (a última paga da sessão)
/// ou Ctrl+Shift+T na gestão de vendas (a escolhida); com <c>pdv.imprime_cupom_troca</c> ligada, também depois do cupom de toda
/// venda. O comprovante da troca sai depois de cada troca registrada (o que voltou, o total e o destino do crédito). Os dois
/// só existem com o <c>troca.registrada</c> anunciado (<see cref="TrocaDisponivelAsync"/>): antes do F3-B53, o
/// Ctrl+Shift+T bipa com "Ação indisponível" e nada sai.
/// </summary>
public sealed partial class ServicoVenda
{
    public const string MensagemSemVendaParaCupomTroca = "Nenhuma venda paga nesta sessão para o cupom de troca.";

    public const string MensagemCupomTrocaCancelada = "A venda cancelada não tem cupom de troca.";

    public const string MensagemCupomTrocaSemImpressora = "Sem impressora configurada neste caixa: o cupom de troca ficou só na tela.";

    /// <summary>
    /// Imprime o cupom de troca da venda <paramref name="vendaId"/> (nula: a última paga desta sessão). A pedido, como a
    /// reimpressão (PDV 22.1): <c>pdv.documento.reimprimir</c> ou a liberação do supervisor, com a auditoria
    /// <c>reimpressao</c> (documento <c>cupom_troca</c>). Devolve o texto (a impressora simulada e a tela) e o aviso da impressora.
    /// </summary>
    public async Task<(string Texto, string? Aviso)> ImprimirCupomTrocaAsync(
        Guid? vendaId = null, LiberacaoConcedida? liberacao = null, CancellationToken ct = default)
    {
        if (!await TrocaDisponivelAsync(ct))
        {
            throw new RegraNegocioException(MensagemTrocaIndisponivel);
        }

        var operador = Operador;
        if (!operador.Tem(PermissoesPdv.Reimprimir) && liberacao is null)
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemSemPermissao);
        }

        var id = vendaId;
        if (id is null)
        {
            var aberta = sessao.SessaoCaixa ?? throw new RegraNegocioException(RepositorioCaixa.MensagemSemSessao);
            id = (await consultas.VendasDaSessaoAsync(aberta.Id, null, ct)).FirstOrDefault(v => v.Ativa)?.Id
                 ?? throw new RegraNegocioException(MensagemSemVendaParaCupomTroca);
        }

        var venda = await ObterVendaAsync(id.Value, ct);
        if (venda.Status == StatusVenda.Cancelada || await consultas.StatusNuvemAsync(venda.Id, ct) is { Cancelada: true })
        {
            throw new RegraNegocioException(MensagemCupomTrocaCancelada);
        }

        if (venda.Status != StatusVenda.Finalizada)
        {
            throw new RegraNegocioException("Só a venda paga tem cupom de troca.");
        }

        var conteudo = await MontarCupomTrocaAsync(venda, ct);
        // A localização: "PDV › Venda" (o Ctrl+Shift+T da tela de venda) ou "PDV › Gestão de vendas" (a escolhida no F12).
        await terminal.RegistrarAuditoriaAsync("reimpressao", operador.Id, "vendas", venda.Id,
            $"Cupom de troca da venda {venda.NumeroExibicao}" + (liberacao is null ? string.Empty : $", liberado por {liberacao.Supervisor.Nome}"),
            vendaId is null ? LocalizacaoSuspensao : LocalizacaoGestaoVendas, liberacao?.Supervisor.Id, ct, liberacao?.Motivo,
            new JsonObject { ["numero"] = venda.NumeroExibicao, ["documento"] = LayoutCupomTroca.TipoDocumentoCupom }.ToJsonString());
        var aviso = await impressao.ImprimirAsync(LayoutCupomTroca.TipoDocumentoCupom, venda.Id, conteudo,
            e => $"Cupom de troca não impresso ({e}) — ficou na fila: o F7 da Central › 3 Impressora e gaveta imprime de novo.", ct: ct,
            semImpressora: MensagemCupomTrocaSemImpressora);
        log.LogInformation("Cupom de troca da venda {Numero} impresso", venda.NumeroExibicao);
        return (impressao.Texto(conteudo), aviso);
    }

    /// <summary>
    /// O cupom de troca automático depois do cupom da venda (<c>pdv.imprime_cupom_troca</c> ligada e a troca anunciada); a
    /// falha vira aviso, a venda já está paga.
    /// </summary>
    private async Task ImprimirCupomTrocaAutomaticoAsync(Venda venda, List<string> avisos, CancellationToken ct)
    {
        try
        {
            var lojaId = sessao.Identidade?.LojaId;
            if (lojaId is null || !await configuracoes.ObterBoolAsync(ChavesConfiguracao.ImprimeCupomTroca, lojaId.Value, false, ct)
                || !await TrocaDisponivelAsync(ct))
            {
                return;
            }

            var conteudo = await MontarCupomTrocaAsync(venda, ct);
            if (await impressao.ImprimirAsync(LayoutCupomTroca.TipoDocumentoCupom, venda.Id, conteudo,
                    e => $"Cupom de troca não impresso ({e}) — ficou na fila para reimpressão (F7).", ct: ct) is { } aviso)
            {
                avisos.Add(aviso);
            }
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogError(e, "Falha ao gerar o cupom de troca da venda {Numero}", venda.NumeroExibicao);
            avisos.Add("Cupom de troca não gerado — imprima pelo Ctrl+Shift+T ou chame o gerente.");
        }
    }

    /// <summary>O cupom de troca da venda: o código <c>CT…</c> deste caixa, os itens sem os cascos e o prazo da loja.</summary>
    private async Task<byte[]> MontarCupomTrocaAsync(Venda venda, CancellationToken ct)
    {
        var vendidaEm = venda.FinalizadaEm ?? relogio.Agora;
        var dia = venda.DiaOperacional ?? DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(vendidaEm, Fuso).DateTime);
        var dados = new DadosCupomTroca(
            sessao.NomeLoja,
            CodigoVale.MontarCupomTroca(sessao.LojaCodigo, venda.NumeroCaixa, venda.Numero),
            venda.NumeroExibicao,
            vendidaEm,
            dia.AddDays(await DiasDoCupomAsync(ct)),
            // O casco cobrado não se troca no caixa (F3-B47): fica fora do cupom.
            venda.ItensAtivos.Where(i => !i.EhCasco).Select(i => new ItemCupomTroca(i.Quantidade, i.Unidade, i.Descricao)).ToList());
        return LayoutCupomTroca.CupomTroca(dados, Fuso, impressao.Colunas);
    }

    /// <summary>
    /// O comprovante da troca registrada (uma via, documento não fiscal): a venda de origem, os itens devolvidos com o valor,
    /// o destino do crédito com o código do vale (nunca os 4 dígitos), o motivo, o operador e quem liberou. A falha vira
    /// aviso: a troca já está gravada.
    /// </summary>
    private async Task ImprimirComprovanteTrocaAsync(
        PedidoTroca pedido, Guid trocaId, decimal valor, string? codigoVale, string? cliente, LiberacaoConcedida? liberacao, DateTimeOffset ocorridaEm,
        List<string> avisos, CancellationToken ct)
    {
        try
        {
            var itens = pedido.Itens.Select(i => new ItemComprovanteTroca(i.Quantidade, i.Descricao, i.ValorTotal)).ToList();
            var destino = pedido.Resolucao switch
            {
                ResolucaoTroca.TrocaImediata => "Troca imediata",
                ResolucaoTroca.ValeTroca => "Vale-troca",
                _ => "Dinheiro",
            };
            var dados = new DadosComprovanteTroca(sessao.NomeLoja, pedido.Venda?.NumeroExibicao, ocorridaEm, itens, valor, destino, codigoVale, cliente,
                pedido.Motivo.Trim(), Operador.Nome, liberacao?.Supervisor.Nome);
            var conteudo = LayoutCupomTroca.ComprovanteTroca(dados, Fuso, impressao.Colunas);
            if (await impressao.ImprimirAsync(LayoutCupomTroca.TipoDocumentoComprovante, trocaId, conteudo,
                    e => $"Comprovante da troca não impresso ({e}) — ficou na fila para reimpressão (F7).", ct: ct) is { } aviso)
            {
                avisos.Add(aviso);
            }
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogError(e, "Falha ao gerar o comprovante da troca {Troca}", trocaId);
            avisos.Add("Comprovante da troca não gerado — a troca está gravada; chame o gerente.");
        }
    }
}
