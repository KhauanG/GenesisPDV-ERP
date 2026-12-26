using System.Globalization;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Protocolo;
using GenesisPDV.Sync.Push;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Servicos;

/// <summary>
/// O vale lido e conferido para o pagamento (PDV 16.11; F3-B46): o <see cref="Vale"/> que o Core recebe, se ele está
/// vencido (pede <c>pdv.troca.fora_prazo</c> ou a liberação) e se veio do espelho por falta de resposta da nuvem.
/// </summary>
/// <param name="Aviso">O que a tela mostra junto (o saldo estimado offline, o valor ajustado ao saldo); nulo sem aviso.</param>
/// <param name="Valor">
/// O valor que o vale paga (o lançamento usa este): o pedido, ou o saldo do vale quando o pedido passava dele (o uso parcial
/// comum, com o padrão "o que falta"; <see cref="RegrasVale.ValorSugerido"/>), já reservado na nuvem.
/// </param>
public sealed record ValePreparado(ValeParaPagamento Vale, bool Vencido, bool Offline, string? Aviso, decimal Valor);

/// <summary>
/// O vale como pagamento no caixa (PDV 16.11; F3-B46; README do PDV › decisão 132). A ordem de <see cref="PrepararValeAsync"/>:
/// o código <c>VC…</c> conferido (DV); o bloqueio deste caixa pelos 5 erros (D227); a consulta online (sem resposta, o espelho, se
/// <c>pdv.vale_exige_online</c> deixa: F3-Q18 = A); a situação (o vencido passa com a permissão ou a liberação, F3-Q17); o valor
/// (≤ saldo, ≤ o que falta, sem troco); os 4 dígitos (D96): online, na reserva da nuvem, que nunca devolve o resumo (D214); offline,
/// contra o <c>conferencia_hash</c> do espelho. O erro nos dígitos, daqui ou da nuvem (<c>CONFERENCIA_INVALIDA</c>), conta na
/// <c>vales_tentativas</c>; o 5º bloqueia o vale neste caixa e grava a auditoria <c>vale_conferencia_bloqueada</c> (o vale, nunca os
/// dígitos). A reserva online passa a "em uso" com o pagamento gravado e é liberada quando ele sai (o Del ou a falha da gravação).
/// Online, o saldo que vale é o menor entre o disponível da nuvem e o estimado do espelho: o que este caixa já usou e a nuvem
/// ainda não conhece (o pagamento lido offline numa venda aberta ou suspensa, a venda na fila, o evento rejeitado) não paga de
/// novo. O pedido acima do saldo paga o saldo (o operador não sabe quanto sobrou no vale depois do uso parcial).
/// </summary>
public sealed partial class ServicoVenda
{
    /// <summary>"VC…" lido no campo da venda (como o crachá, F3-B27): o vale entra pelo F10.</summary>
    public const string MensagemValeNoCampo = "Vale: use no pagamento (F10).";

    public const string MensagemValeSemDigitos = "Digite os 4 dígitos de conferência impressos no vale.";

    /// <summary>
    /// A venda com pagamento em vale só sobe no <c>venda.finalizada</c> v3 (a nuvem deixou de anunciá-la depois do lançamento).
    /// </summary>
    public const string MensagemValeSemV3 =
        "A nuvem não aceita mais o vale como pagamento neste caixa: remova o pagamento em vale (Del) e use outra forma.";

    /// <summary>
    /// O saldo e a validade do vale lido nesta sessão do app, para o cupom (a reimpressão usa o espelho): o saldo que a nuvem
    /// ou o espelho deram na leitura, antes do pagamento.
    /// </summary>
    private readonly Dictionary<Guid, ValeParaPagamento> _valesLidos = [];

    /// <summary>O crédito da troca imediata, se foi o operador logado que fez a troca (nulo para os outros).</summary>
    private CreditoTroca? CreditoDoOperador => CreditoTrocaPendente is { } credito && credito.OperadorId == sessao.Operador?.Id ? credito : null;

    /// <summary>O vale como pagamento (a forma <c>vale</c> aparece): o <c>venda.finalizada</c> v3 anunciado (<see cref="RecursoNuvem.OndaR4"/>).</summary>
    public async Task<bool> ValeDisponivelAsync(CancellationToken ct = default) =>
        vales is not null && await repositorioCaixa.RecursoDisponivelAsync(RecursoNuvem.OndaR4.Tipo, RecursoNuvem.OndaR4.Versao, ct);

    /// <summary>
    /// A permissão que o lançamento do vale ainda pede ao supervisor (o vencido sem <c>pdv.troca.fora_prazo</c>), ou nula. A
    /// liberação vira a linha <c>forma_pagamento</c> de <c>liberacoes</c> com o motivo (padrão até a confirmação do dono).
    /// </summary>
    public string? PermissaoDoVale(ValePreparado preparado)
    {
        ArgumentNullException.ThrowIfNull(preparado);
        return preparado.Vencido && !Operador.Tem(PermissoesPdv.TrocaForaPrazo) ? PermissoesPdv.TrocaForaPrazo : null;
    }

    /// <summary>
    /// Lê e confere o vale para pagar <paramref name="valor"/> nesta venda (a ordem está no resumo da classe). Com a nuvem
    /// respondendo, a reserva fica feita para o id de pagamento que o <see cref="ValePreparado.Vale"/> leva.
    /// </summary>
    public async Task<ValePreparado> PrepararValeAsync(
        FormaPagamentoInfo forma, string lido, string? digitos, decimal valor, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(forma);
        var venda = Atual ?? throw new RegraNegocioException("Não há venda em andamento.");
        if (forma.Fluxo != FluxoPagamento.Vale || vales is null)
        {
            throw new RegraNegocioException($"A forma {forma.Descricao} não recebe vale.");
        }

        var codigo = CodigoDoVale(lido);
        var conferencia = string.IsNullOrWhiteSpace(digitos) ? null : digitos.Trim();
        // O vale da troca imediata (F3-B47): o caixa acabou de gerar os dígitos e os manda ele mesmo, só para quem fez a
        // troca (outro operador no caixa lê o vale impresso, com os dígitos dele).
        if (conferencia is null && CreditoDoOperador is { } credito && credito.Codigo == codigo)
        {
            conferencia = credito.Digitos;
        }

        var local = await vales.PorCodigoAsync(codigo, ct);
        await LiberarReservasDosResgatesConfirmadosAsync(ct);
        var consulta = consultasOnline is null ? ResultadoOnline<RespostaConsultaVale>.SemResposta : await consultasOnline.ConsultarValeAsync(codigo, ct);
        if (consulta.Recusa is { Status: System.Net.HttpStatusCode.NotFound } && local is not null && (await ValeACaminhoAsync(local.Id, ct)).ACaminho)
        {
            // O vale que este caixa emitiu e a nuvem ainda não recebeu: o de uma troca cujo troca.registrada ainda sobe
            // (F3-B47) ou o avulso cujo vale.emitido ainda sobe (F3-B48). Segue pelo espelho, como offline (e só existe aqui,
            // então nem pdv.vale_exige_online o recusa). O evento recusado pela nuvem, ou o vale que não é daqui, continua
            // "não encontrado" (a nuvem é quem sabe).
            return await PrepararValeOfflineAsync(local, codigo, conferencia, valor, venda, null, ct, aCaminho: true);
        }

        if (consulta.Recusa is { } recusa)
        {
            throw new RegraNegocioException(recusa.Status == System.Net.HttpStatusCode.NotFound ? $"Vale {codigo} não encontrado." : recusa.Message);
        }

        if (consulta.Resposta is { } online)
        {
            // O espelho do mesmo vale limita o disponível da nuvem (o resumo da classe): o mínimo é conservador.
            var disponivel = DinheiroDoProtocolo(online.Disponivel);
            var mesmo = local is not null && local.Id == online.Id;
            var saldo = mesmo ? Math.Min(disponivel, local!.Saldo) : disponivel;
            // A linha local que o caixa cancelou (o vale.cancelado ainda subindo, F3-B48) continua cancelada para este caixa,
            // como no resgate: a nuvem que ainda não o aplicou diria "ativo".
            var status = mesmo && local!.Status == StatusVale.Cancelado ? StatusVale.Cancelado : online.Status;
            var noCaixa = new ValeParaPagamento(
                online.Id, online.Codigo, status, saldo, DateOnly.ParseExact(online.Validade, "yyyy-MM-dd", CultureInfo.InvariantCulture),
                null, Online: true, PagamentoVendaId: IdGerador.Novo());
            await ExigirNaoBloqueadoAsync(noCaixa, ct);
            var (situacao, aPagar) = ConferirSituacao(noCaixa, valor, venda);
            if (online.ExigeConferencia && conferencia is null)
            {
                throw new RegraNegocioException(MensagemValeSemDigitos);
            }

            var reserva = await consultasOnline!.ReservarValeAsync(
                noCaixa.Id, new RequisicaoReservaVale(venda.Id, noCaixa.PagamentoVendaId!.Value, FormatoProtocolo.Dinheiro(aPagar), conferencia), IdGerador.Novo(), ct);
            if (reserva.Resposta is not null)
            {
                await vales.ZerarAsync(noCaixa.Id, ct: ct);
                _valesLidos[noCaixa.Id] = noCaixa;
                return new ValePreparado(noCaixa, situacao == SituacaoVale.Vencido, Offline: false, AvisoAjuste(aPagar, valor), aPagar);
            }

            if (reserva.Recusa is { } recusada)
            {
                if (recusada.Codigo == "CONFERENCIA_INVALIDA" && conferencia is not null)
                {
                    await ErroNaConferenciaAsync(noCaixa, ct);
                }

                throw new RegraNegocioException(recusada.Message);
            }

            // A reserva sem resposta (a rede caiu entre a consulta e a reserva, ou a resposta se perdeu depois das
            // repetições): segue pelo espelho, como sem internet, mas com o id de pagamento da reserva tentada. Se a nuvem a
            // gravou, a venda a consome na chegada e o heartbeat a estende (reservas_vale_em_uso); o Esc e o Del a liberam.
            // Sem o id, ela ficaria órfã até expirar, contando contra o vale nos outros caixas.
            log.LogInformation("Reserva do vale {Codigo} sem resposta: segue pelo espelho", codigo);
            try
            {
                return await PrepararValeOfflineAsync(local, codigo, conferencia, valor, venda, noCaixa.PagamentoVendaId, ct);
            }
            catch (RegraNegocioException)
            {
                // Recusado pelo espelho (a loja que exige internet, o saldo, os dígitos): a reserva tentada sai, por garantia.
                await LiberarReservaValeAsync(noCaixa.Id, noCaixa.PagamentoVendaId!.Value, CancellationToken.None);
                throw;
            }
        }

        return await PrepararValeOfflineAsync(local, codigo, conferencia, valor, venda, null, ct);
    }

    /// <summary>
    /// Sem resposta da nuvem (F3-Q18 = A): o vale do espelho, com o saldo estimado (MD 4.5) e os 4 dígitos conferidos aqui;
    /// com <c>pdv.vale_exige_online</c> ligada, recusa.
    /// </summary>
    /// <param name="reservaTentada">O id de pagamento da reserva que ficou sem resposta (o pagamento o leva); nulo sem reserva.</param>
    /// <param name="aCaminho">O vale que este caixa emitiu e a nuvem ainda não tem (o 404 dela): passa com <c>pdv.vale_exige_online</c>.</param>
    private async Task<ValePreparado> PrepararValeOfflineAsync(
        ValeParaPagamento? local, string codigo, string? conferencia, decimal valor, Venda venda, Guid? reservaTentada, CancellationToken ct,
        bool aCaminho = false)
    {
        // O vale da troca imediata deste caixa passa mesmo com pdv.vale_exige_online: a nuvem ainda não o conhece (F3-B47).
        var doCredito = local is not null && CreditoDoOperador?.ValeId == local.Id;
        await ExigirValeOnlineDaLojaAsync(aCaminho || doCredito, ct);

        if (local is null)
        {
            throw new RegraNegocioException($"Vale {codigo} não encontrado neste caixa, e sem conexão com a nuvem para consultá-lo.");
        }

        if (reservaTentada is { } tentada)
        {
            local = local with { PagamentoVendaId = tentada };
        }

        await ExigirNaoBloqueadoAsync(local, ct);
        var (situacao, aPagar) = ConferirSituacao(local, valor, venda);
        var exige = local.ConferenciaHash is not null && (sessao.Identidade is not { } loja
                                                         || await configuracoes.ObterBoolAsync(ChavesConfiguracao.ValeExigeConferencia, loja.LojaId, ct));
        if (exige)
        {
            if (conferencia is null)
            {
                throw new RegraNegocioException(MensagemValeSemDigitos);
            }

            if (!ConferenciaVale.Conferir(local.Codigo, conferencia, local.ConferenciaHash))
            {
                await ErroNaConferenciaAsync(local, ct);
                throw new RegraNegocioException("Código de conferência do vale não confere.");
            }

            await vales!.ZerarAsync(local.Id, ct: ct);
        }

        _valesLidos[local.Id] = local;
        var aviso = $"Sem conexão: saldo estimado pelo caixa, R$ {NumeroBr.Dinheiro(local.Saldo)}.";
        return new ValePreparado(local, situacao == SituacaoVale.Vencido, Offline: true,
            AvisoAjuste(aPagar, valor) is { } ajuste ? $"{aviso} {ajuste}" : aviso, aPagar);
    }

    /// <summary>O aviso do pedido que passava do saldo e ficou no saldo; nulo quando o valor é o pedido.</summary>
    private static string? AvisoAjuste(decimal aPagar, decimal pedido) =>
        aPagar == pedido ? null : $"O vale tinha só R$ {NumeroBr.Dinheiro(aPagar)}: o pagamento em vale ficou em R$ {NumeroBr.Dinheiro(aPagar)}.";

    /// <summary>
    /// Libera o vale bloqueado neste caixa pelos 5 erros (D227) antes dos 15 minutos: só quem tem <c>pdv.troca.realizar</c>
    /// (o operador ou o supervisor da liberação). Grava a auditoria <c>liberacao</c> (o vale, nunca os dígitos).
    /// </summary>
    public async Task LiberarValeBloqueadoAsync(string lido, LiberacaoConcedida? liberacao, CancellationToken ct = default)
    {
        if (vales is null)
        {
            throw new RegraNegocioException("O vale como pagamento não está disponível neste caixa.");
        }

        var quem = liberacao?.Supervisor ?? Operador;
        if (!quem.Tem(PermissoesPdv.TrocaRealizar))
        {
            throw new RegraNegocioException($"{quem.Nome} não tem a permissão de troca para liberar o vale bloqueado.");
        }

        var codigo = CodigoDoVale(lido);
        var valeId = (await vales.PorCodigoAsync(codigo, ct))?.Id
                     ?? (consultasOnline is null ? null : (await consultasOnline.ConsultarValeAsync(codigo, ct)).Resposta?.Id)
                     ?? throw new RegraNegocioException($"Vale {codigo} não encontrado.");
        await vales.ZerarAsync(valeId, liberarBloqueio: true, ct);
        await terminal.RegistrarAuditoriaAsync("liberacao", Operador.Id, "vales", valeId,
            $"Vale {codigo} desbloqueado neste caixa por {quem.Nome}", "PDV › Pagamento", liberacao?.Supervisor.Id, ct, liberacao?.Motivo);
    }

    /// <summary>O código lido normalizado (<c>CodigoVale.ConferirVale</c>, vetores do F3-B5), ou a recusa.</summary>
    private static string CodigoDoVale(string? lido)
    {
        var codigo = CodigoVale.ConferirVale(lido);
        return codigo is { Valido: true, Codigo: { } c }
            ? c
            : throw new RegraNegocioException(codigo.Motivo == MotivoCodigoInvalido.DigitoVerificador
                ? "Código do vale com dígito errado: confira a leitura ou digite de novo."
                : "Código do vale inválido: leia o código de barras do vale (VC…).");
    }

    /// <summary>O vale bloqueado neste caixa pelos 5 erros (D227) não chega à conferência.</summary>
    private async Task ExigirNaoBloqueadoAsync(ValeParaPagamento vale, CancellationToken ct)
    {
        var tentativas = await vales!.TentativasAsync(vale.Id, ct);
        if (RegrasVale.Bloqueado(tentativas.BloqueadoAte, relogio.Agora))
        {
            throw new RegraNegocioException(MensagemBloqueado(vale, tentativas.BloqueadoAte!.Value));
        }
    }

    private string MensagemBloqueado(ValeParaPagamento vale, DateTimeOffset ate) =>
        $"Vale {vale.Codigo} bloqueado neste caixa até {TimeZoneInfo.ConvertTime(ate, Fuso):HH:mm} por erros nos dígitos de conferência "
        + "(ou até a liberação de quem tem a permissão de troca).";

    /// <summary>
    /// A situação (o vencido passa adiante) e o valor (≤ saldo, ≤ falta), antes da reserva e dos dígitos. O pedido acima do
    /// saldo vira o saldo (<see cref="RegrasVale.ValorSugerido"/>): o operador pede com o padrão da tela (o que falta) sem
    /// saber o que sobrou no vale; o acima do que falta continua recusado (o vale não dá troco).
    /// </summary>
    private (SituacaoVale Situacao, decimal Valor) ConferirSituacao(ValeParaPagamento vale, decimal valor, Venda venda)
    {
        var hoje = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(relogio.Agora, Fuso).DateTime);
        var situacao = RegrasVale.Situacao(vale, hoje);
        if (situacao is not (SituacaoVale.Utilizavel or SituacaoVale.Vencido))
        {
            throw new RegraNegocioException(RegrasVale.Mensagem(situacao, vale));
        }

        if (venda.PagamentosAtivos.Any(p => p.ValeId == vale.Id))
        {
            throw new RegraNegocioException($"O vale {vale.Codigo} já está nesta venda.");
        }

        var aPagar = valor > vale.Saldo && valor <= venda.Falta ? RegrasVale.ValorSugerido(vale.Saldo, venda.Falta) : valor;
        RegrasVale.ValidarValor(aPagar, vale.Saldo, venda.Falta);
        return (situacao, aPagar);
    }

    /// <summary>Mais um erro nos 4 dígitos: no 5º, o bloqueio, com a auditoria <c>vale_conferencia_bloqueada</c>.</summary>
    private async Task ErroNaConferenciaAsync(ValeParaPagamento vale, CancellationToken ct)
    {
        var (tentativas, bloqueou) = await vales!.RegistrarErroAsync(vale.Id, ct);
        if (bloqueou)
        {
            await terminal.RegistrarAuditoriaAsync("vale_conferencia_bloqueada", Operador.Id, "vales", vale.Id,
                $"Vale {vale.Codigo} bloqueado neste caixa por {RegrasVale.ErrosParaBloquear} erros seguidos nos dígitos de conferência",
                "PDV › Pagamento", ct: ct);
            throw new RegraNegocioException(MensagemBloqueado(vale, tentativas.BloqueadoAte!.Value));
        }

        throw new RegraNegocioException(
            $"Código de conferência do vale não confere: restam {RegrasVale.Restantes(tentativas.Erros)} tentativas antes do bloqueio.");
    }

    /// <summary>
    /// O operador desistiu do vale já preparado (Esc no diálogo, a liberação recusada): a reserva online feita para ele é
    /// liberada, e também a que ficou sem resposta (o vale do espelho com o id dela), por garantia.
    /// </summary>
    public Task DesistirDoValeAsync(ValePreparado? preparado, CancellationToken ct = default) =>
        preparado?.Vale is { PagamentoVendaId: { } pagamento } vale ? LiberarReservaValeAsync(vale.Id, pagamento, ct) : Task.CompletedTask;

    /// <summary>A reserva online do pagamento passa a "em uso" (o pagamento gravado); sem resposta, a nuvem a expira sozinha.</summary>
    private async Task MarcarValeEmUsoAsync(ValeParaPagamento? vale, CancellationToken ct)
    {
        if (vale is not { Online: true, PagamentoVendaId: { } pagamento } || consultasOnline is null)
        {
            return;
        }

        var r = await consultasOnline.MarcarReservaEmUsoAsync(vale.Id, pagamento, IdGerador.Novo(), ct);
        if (r.Resposta is null)
        {
            log.LogWarning("Reserva do vale {Codigo} não passou a em uso ({Codigo2}): a venda segue, a nuvem confere na chegada", vale.Codigo, r.Codigo ?? "sem resposta");
        }
    }

    /// <summary>Libera a reserva do pagamento em vale que saiu (o Del, a gravação que falhou); a falha só vai para o log.</summary>
    private async Task LiberarReservaValeAsync(Guid valeId, Guid pagamentoVendaId, CancellationToken ct)
    {
        if (consultasOnline is null)
        {
            return;
        }

        try
        {
            var r = await consultasOnline.LiberarReservaValeAsync(valeId, pagamentoVendaId, IdGerador.Novo(), ct);
            if (r.Resposta is null)
            {
                log.LogInformation("Reserva do vale {Vale} não liberada ({Codigo}): expira sozinha", valeId, r.Codigo ?? "sem resposta");
            }
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogWarning(e, "Falha ao liberar a reserva do vale {Vale}", valeId);
        }
    }

    /// <summary>
    /// O saldo que fica e a validade de cada vale da venda, para o cupom (16.11): o lido nesta sessão menos o pago; na
    /// reimpressão (o app reaberto), o estimado do espelho, que já desconta a utilização da venda.
    /// </summary>
    private async Task<IReadOnlyDictionary<Guid, Fiscal.ValeNoCupom>?> ValesDoCupomAsync(Venda? venda, CancellationToken ct)
    {
        if (venda is null || vales is null || !venda.PagamentosEmVale.Any())
        {
            return null;
        }

        var lista = new Dictionary<Guid, Fiscal.ValeNoCupom>();
        foreach (var p in venda.PagamentosEmVale)
        {
            var valeId = p.ValeId!.Value;
            if (_valesLidos.TryGetValue(valeId, out var lido))
            {
                lista[valeId] = new Fiscal.ValeNoCupom(Math.Max(0m, lido.SaldoRestante(p.Valor)), lido.Validade);
            }
            else if (await vales.PorIdAsync(valeId, ct) is { } espelho)
            {
                lista[valeId] = new Fiscal.ValeNoCupom(Math.Max(0m, espelho.Saldo), espelho.Validade);
            }
        }

        return lista;
    }

    private static decimal DinheiroDoProtocolo(string texto) => decimal.Parse(texto, NumberStyles.Number, CultureInfo.InvariantCulture);
}
