using System.Text.Json.Nodes;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Fiscal;
using GenesisPDV.Sync.Eventos;
using GenesisPDV.Sync.Protocolo;
using GenesisPDV.Sync.Push;

namespace GenesisPDV.App.Servicos;

/// <summary>
/// A baixa interna no caixa (avaria, consumo na loja; PDV 16.14, 13.3, 21.2, 21.6; Fase 3, F3-B52; D102; README do PDV ›
/// decisão 136): a forma <c>consumo_interno</c> aparece só com a v3 do <c>venda.finalizada</c> anunciada
/// (<see cref="RecursoNuvem.OndaR4"/>, o mesmo portão do vale), vale sempre pelo total e sozinha, sem troco, sem gaveta e
/// sem CPF, com o motivo (3 a 255) em <c>vendas.observacao</c> (e, com liberação, também na descrição da auditoria
/// <c>liberacao</c>) e a liberação de quem tem <c>pdv.pagamento.consumo_interno</c> (a linha <c>consumo_interno</c>; quem
/// tem a permissão lança sem a linha, mas informa o motivo). Sai o comprovante "BAIXA INTERNA - NÃO É DOCUMENTO FISCAL"; o
/// fechamento não conta a forma; o cancelamento só "cancela a baixa" (nada sai da gaveta); a troca é recusada. Com uma
/// forma de baixa oferecida na loja, o vendedor sai do <c>F10</c> e passa ao primeiro pagamento que não seja a baixa, e o
/// limite de valor passa a ser conferido em todo pagamento que não seja a baixa (e no <c>F10</c> da venda que já tem um),
/// porque a baixa não tem vendedor nem limite: a forma já pede o supervisor.
/// </summary>
public sealed partial class ServicoVenda
{
    /// <summary>A venda de baixa interna só sobe no <c>venda.finalizada</c> v3 (a nuvem deixou de anunciá-la depois do lançamento).</summary>
    public const string MensagemBaixaInternaSemV3 =
        "A nuvem não aceita mais a baixa interna neste caixa: remova a baixa (Del) e cancele a venda, ou use outra forma.";

    /// <summary>
    /// O nome de quem liberou a baixa nesta sessão do app, pelo id (o comprovante sai logo depois do lançamento; o espelho
    /// de usuários pode não ter o supervisor, como o da demonstração).
    /// </summary>
    private readonly Dictionary<Guid, string> _liberouBaixa = [];

    /// <summary>A forma <c>consumo_interno</c> pode aparecer neste caixa: o <c>venda.finalizada</c> v3 anunciado (F3-B52).</summary>
    public Task<bool> BaixaInternaDisponivelAsync(CancellationToken ct = default) =>
        repositorioCaixa.RecursoDisponivelAsync(RecursoNuvem.OndaR4.Tipo, RecursoNuvem.OndaR4.Versao, ct);

    /// <summary>
    /// Há forma de baixa interna oferecida na loja (ativa, "usa no PDV", com a v3 anunciada): o vendedor
    /// (<c>pdv.solicita_vendedor_finalizacao</c>) sai do <c>F10</c> e passa ao primeiro pagamento que não seja a baixa, e o
    /// limite de valor (<see cref="ConferirLimiteValorAsync"/>) passa a todo pagamento que não seja a baixa (F3-B52). Sem a
    /// forma, nada muda.
    /// </summary>
    public async Task<bool> BaixaInternaOferecidaAsync(CancellationToken ct = default) =>
        (await FormasPagamentoAsync(ct)).Any(f => f.Fluxo == FluxoPagamento.BaixaInterna);

    /// <summary>
    /// O primeiro pagamento que não é a baixa, com a baixa oferecida na loja (F3-B52): é nele que o vendedor é perguntado, e
    /// não no <c>F10</c>.
    /// </summary>
    public async Task<bool> ConfereNoPrimeiroPagamentoAsync(FormaPagamentoInfo forma, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(forma);
        return forma.Fluxo != FluxoPagamento.BaixaInterna && Atual is { } venda && !venda.PagamentosAtivos.Any()
               && await BaixaInternaOferecidaAsync(ct);
    }

    /// <summary>
    /// O pagamento confere o limite de valor (F3-B52): com a baixa oferecida na loja, <b>todo</b> pagamento que não é a baixa
    /// (não só o primeiro: o Esc volta aos itens com o pagamento lançado, e o item incluído depois pode passar do limite). O
    /// <see cref="ConferirLimiteValorAsync"/> é idempotente pelo <see cref="Venda.LimiteValorLiberadoAte"/>: até o total já
    /// liberado, nada é pedido de novo. Sem a baixa oferecida, o <c>F10</c> já conferiu (como antes do bloco).
    /// </summary>
    public async Task<bool> ConfereLimiteNoPagamentoAsync(FormaPagamentoInfo forma, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(forma);
        return forma.Fluxo != FluxoPagamento.BaixaInterna && Atual is not null && await BaixaInternaOferecidaAsync(ct);
    }

    /// <summary>
    /// O <c>F10</c> (e a tela de pagamento reaberta) confere o limite de valor (F3-B24): sempre sem a baixa oferecida na loja;
    /// com ela, só quando a venda já tem pagamento que não é a baixa (ela deixou de poder ser uma baixa, e o item incluído
    /// depois do Esc tem de passar pelo limite já no <c>F10</c>; F3-B52).
    /// </summary>
    public async Task<bool> LimiteNoF10Async(CancellationToken ct = default) =>
        Atual is { } venda && venda.PagamentosAtivos.Any(p => p.TipoForma != RegrasFormaPagamento.TipoBaixaInterna)
        || !await BaixaInternaOferecidaAsync(ct);

    /// <summary>
    /// Lança a baixa interna (PDV 16.14; F3-B52) com o <paramref name="motivo"/> e, sem
    /// <c>pdv.pagamento.consumo_interno</c> (ou na forma com senha), a <paramref name="liberacao"/> do supervisor, que vira a
    /// linha de <c>liberacoes</c> (<c>consumo_interno</c> quando faltou a permissão ao operador; <c>forma_pagamento</c> quando
    /// a liberação foi só da forma com senha, porque o supervisor só precisou de <c>pdv.pagamento.forma_com_senha</c>) e a
    /// auditoria <c>liberacao</c> do mesmo commit. O motivo da baixa vai na própria venda (<c>vendas.observacao</c>) e na
    /// descrição e no <c>depois</c> (<c>motivo_baixa</c>) dessa auditoria; o motivo da auditoria e da linha é o que o
    /// supervisor digitou. Nenhuma ação nova de auditoria. Quitado o total (sempre: a baixa vale pelo total), finaliza.
    /// </summary>
    public async Task<ResultadoFinalizacao> LancarBaixaInternaAsync(
        FormaPagamentoInfo forma, string motivo, LiberacaoConcedida? liberacao = null, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(forma);
        var exigidas = PermissoesParaLancar(forma);
        if (exigidas.Count > 0 && liberacao is null)
        {
            throw new RegraNegocioException($"A forma {forma.Descricao} exige a liberação do supervisor.");
        }

        if (liberacao is not null && exigidas.FirstOrDefault(p => !liberacao.Supervisor.Tem(p)) is { } faltando)
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão {faltando} para liberar {forma.Descricao}.");
        }

        // A baixa só sobe na v3 (F3-B51): com a v3 retirada depois de a forma aparecer, nada é lançado.
        if (!await BaixaInternaDisponivelAsync(ct))
        {
            throw new RegraNegocioException(MensagemBaixaInternaSemV3);
        }

        if (liberacao is not null)
        {
            _liberouBaixa[liberacao.Supervisor.Id] = liberacao.Supervisor.Nome;
        }

        var supervisor = liberacao is null
            ? null
            : new Liberacao(liberacao.Supervisor.Id, liberacao.Supervisor.LimiteDescontoEfetivoPct, liberacao.Motivo, liberacao.ConcedidaEm,
                liberacao.Supervisor.Master);
        var acao = exigidas.Contains(PermissoesPdv.ConsumoInterno) ? AcaoLiberacao.ConsumoInterno : AcaoLiberacao.FormaPagamento;
        await ExecutarAsync(
            v => v.LancarBaixaInterna(forma, motivo, relogio.Agora, supervisor, acao),
            (v, p) => AuditoriaBaixaInterna(forma, p, v.Observacao, liberacao),
            ct);
        return await FinalizarAsync(ct);
    }

    /// <summary>
    /// A auditoria <c>liberacao</c> da baixa liberada pelo supervisor (F3-B52; PDV 16.14 item 4): a descrição traz a forma, o
    /// valor, quem liberou e o motivo da baixa; o <c>depois</c>, também o <c>motivo_baixa</c>. Sem liberação (quem tem a
    /// permissão), nenhuma auditoria: o motivo fica em <c>vendas.observacao</c>.
    /// </summary>
    private List<RegistroAuditoria> AuditoriaBaixaInterna(FormaPagamentoInfo forma, PagamentoVenda p, string? motivoBaixa, LiberacaoConcedida? liberacao)
    {
        if (liberacao is null)
        {
            return [];
        }

        var valor = $"R$ {NumeroBr.Dinheiro(p.Valor)}";
        return
        [
            new RegistroAuditoria("liberacao", Operador.Id, "pagamentos_venda", p.Id,
                $"Baixa interna ({forma.Descricao}) de {valor} liberada por {liberacao.Supervisor.Nome}: {motivoBaixa}", liberacao.Supervisor.Id,
                "PDV › Pagamento", liberacao.Motivo,
                Depois: new JsonObject
                {
                    ["forma_pagamento"] = forma.Descricao,
                    ["valor"] = FormatoProtocolo.Dinheiro(p.Valor),
                    ["motivo_baixa"] = motivoBaixa,
                }.ToJsonString()),
        ];
    }

    /// <summary>
    /// O nome de quem liberou a baixa interna, para o comprovante (F3-B52): o supervisor do <c>autorizado_por_id</c> do próprio
    /// pagamento da baixa (a liberação daquele lançamento, nunca a de um pagamento apagado antes com Del, cuja linha de
    /// <c>liberacoes</c> continua na venda), ou, sem ele, o operador que tinha a permissão. Vale também na reimpressão da baixa
    /// cancelada (o pagamento estornado, a regra do <see cref="LayoutComprovanteVenda.EhBaixaInterna"/>). Nulo fora da baixa.
    /// </summary>
    private async Task<string?> QuemLiberouBaixaAsync(Venda? venda, string nomeOperador, CancellationToken ct)
    {
        if (venda is null || !LayoutComprovanteVenda.EhBaixaInterna(venda))
        {
            return null;
        }

        var autorizou = venda.Pagamentos
            .LastOrDefault(p => p.Status is StatusPagamento.Aprovado or StatusPagamento.Estornado && p.TipoForma == RegrasFormaPagamento.TipoBaixaInterna)?
            .Detalhe.AutorizadoPorId;
        if (autorizou is not { } id)
        {
            return $"{nomeOperador} (com a permissão)";
        }

        return _liberouBaixa.GetValueOrDefault(id)
               ?? (sessao.Operador is { } logado && logado.Id == id ? logado.Nome : await consultas.NomeUsuarioAsync(id, ct))
               ?? "supervisor";
    }

    /// <summary>A venda paga com a forma de baixa interna precisa da v3 (F3-B52): a versão escolhida, ou a recusa.</summary>
    private async Task<int> VersaoDaBaixaInternaAsync(Venda venda, int versao, CancellationToken ct)
    {
        if (!venda.PagamentosAtivos.Any(p => p.TipoForma == RegrasFormaPagamento.TipoBaixaInterna)
            || versao >= FabricaEventos.VersaoVendaFinalizadaComodato)
        {
            return versao;
        }

        return await repositorioCaixa.RecursoDisponivelAsync("venda.finalizada", FabricaEventos.VersaoVendaFinalizadaComodato, ct)
            ? FabricaEventos.VersaoVendaFinalizadaComodato
            : throw new RegraNegocioException(MensagemBaixaInternaSemV3);
    }
}
