using System.Globalization;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Eventos;
using GenesisPDV.Sync.Protocolo;
using GenesisPDV.Sync.Push;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Servicos;

/// <summary>As operações do F11 › C que a nuvem deste caixa já aceita (cada uma pelo recurso do próprio tipo).</summary>
public sealed record OperacoesVale(bool Emitir, bool Resgatar, bool Cancelar)
{
    /// <summary>Alguma operação existe: a opção "C Vales" aparece no F11.</summary>
    public bool Alguma => Emitir || Resgatar || Cancelar;
}

/// <summary>A emissão avulsa que o operador montou (a tela já aplicou as regras; o serviço confere de novo).</summary>
/// <param name="NomeCliente">O nome do cliente para o vale impresso (nulo sem cliente).</param>
public sealed record PedidoValeAvulso(decimal Valor, string Motivo, Guid? ClienteId, string? NomeCliente = null);

/// <summary>A operação gravada: o vale (o código, nunca os dígitos), o valor e os avisos da impressora e da gaveta.</summary>
public sealed record ResultadoValeAvulso(Guid ValeId, string Codigo, decimal Valor, IReadOnlyList<string> Avisos);

/// <summary>
/// O vale lido para o resgate em dinheiro: o <see cref="Vale"/> com o saldo que vale (online, o menor entre a nuvem e o
/// estimado do espelho; offline, o estimado), se a nuvem respondeu, se os 4 dígitos são pedidos e se está vencido.
/// </summary>
/// <param name="TrocaDoVale">A troca deste caixa que emitiu o vale e que a nuvem ainda não tem (a dependência do evento).</param>
/// <param name="Aviso">O que a tela mostra junto (o saldo estimado sem conexão); nulo sem aviso.</param>
public sealed record ValeParaResgate(
    ValeAvulsoNoCaixa Vale, bool Online, bool ExigeDigitos, bool Vencido, Guid? TrocaDoVale, string? Aviso);

/// <summary>O vale deste caixa e da sessão aberta lido para o cancelamento, com o saldo que o caixa enxerga.</summary>
public sealed record ValeParaCancelar(ValeAvulsoNoCaixa Vale, Guid? TrocaDoVale, string? Aviso);

/// <summary>
/// As operações de vale avulsas no caixa (F11 › C; PDV 23; SYNC 9.17; F3-B48; D97 = F3-Q26 (A);
/// README do PDV › decisão 134):
/// <list type="bullet">
/// <item><b>Emitir</b> o vale-compra avulso (<c>pdv.vale.emitir</c>): o valor, o motivo (na auditoria <c>criar</c>; o vale
/// não tem a coluna), o cliente acima de <c>pdv.vale_exige_cliente_acima</c>; o código <c>VC…</c> do caixa, a validade de
/// <c>pdv.vale_compra_validade_dias</c>, os 4 dígitos com <c>pdv.vale_exige_conferencia</c>; impresso no layout do F3-B47
/// ("VALE-COMPRA"); <c>vale.emitido</c>.</item>
/// <item><b>Resgatar</b> o saldo em dinheiro (<c>pdv.troca.devolver_dinheiro</c>; o vencido, também
/// <c>pdv.troca.fora_prazo</c>): o vale lido como no pagamento (F3-B46: a consulta online, o espelho sem resposta se
/// <c>pdv.vale_exige_online</c> deixa, os 4 dígitos com o limite de erros deste caixa); online, os dígitos e o valor passam
/// pela reserva da nuvem (SYNC 14.4), que fica até a nuvem confirmar o <c>vale.utilizado</c>; o dinheiro sai da gaveta
/// como <c>devolucao_troca</c> sem troca; <c>vale.utilizado</c>.</item>
/// <item><b>Cancelar</b> o vale emitido neste terminal na sessão aberta (<c>pdv.troca.realizar</c>): o motivo, o saldo
/// zerado pelo movimento <c>cancelamento</c>, a linha local já cancelada (o próximo uso recusa); <c>vale.cancelado</c>. O
/// vale perdido: cancela-se e emite-se outro avulso com o saldo (a tela oferece na sequência).</item>
/// </list>
/// Quem não tem a permissão pede a liberação, e o supervisor precisa de todas as que faltam ao operador. Nada disso existe
/// antes do anúncio da nuvem (F3-B53): cada operação abre pelo recurso do próprio tipo.
/// </summary>
public sealed partial class ServicoVenda
{
    public const string MensagemValesIndisponivel = "Opção indisponível nesta versão.";

    public const string MensagemValeComVendaAberta = "Finalize ou cancele a venda em andamento antes das operações de vale.";

    public const string LocalizacaoVales = "PDV › Vales";

    public const string MensagemValeExigeOnline = "Sem conexão com a nuvem: nesta loja o vale só é aceito com o caixa online.";

    /// <summary>
    /// As reservas da nuvem dos resgates online gravados (SYNC 14.4): cada uma fica até a nuvem confirmar o
    /// <c>vale.utilizado</c> e sai na leitura de vale seguinte (<see cref="LiberarReservasDosResgatesConfirmadosAsync"/>); o
    /// app fechado antes disso deixa a nuvem expirá-la sozinha (10 min).
    /// </summary>
    private readonly List<ReservaDoResgate> _reservasDosResgates = [];

    /// <summary>A reserva do resgate (o <c>pagamento_venda_id</c> = o id do movimento de utilização) e o evento que a libera.</summary>
    private sealed record ReservaDoResgate(Guid ValeId, Guid PagamentoVendaId, Guid EventoId);

    private static string MensagemCreditoPendente(string codigo) =>
        $"O vale {codigo} é o crédito da troca imediata e ainda não saiu: use-o na venda ou cancele a venda.";

    /// <summary>As operações do F11 › C que a nuvem anunciou (<see cref="RecursoNuvem.ValesR4"/> e os do resgate e do cancelamento).</summary>
    public async Task<OperacoesVale> OperacoesValeAsync(CancellationToken ct = default)
    {
        if (vales is null)
        {
            return new OperacoesVale(false, false, false);
        }

        return new OperacoesVale(
            await repositorioCaixa.RecursoDisponivelAsync(RecursoNuvem.ValesR4.Tipo, RecursoNuvem.ValesR4.Versao, ct),
            await repositorioCaixa.RecursoDisponivelAsync(RecursoNuvem.ValeUtilizadoR4.Tipo, RecursoNuvem.ValeUtilizadoR4.Versao, ct),
            await repositorioCaixa.RecursoDisponivelAsync(RecursoNuvem.ValeCanceladoR4.Tipo, RecursoNuvem.ValeCanceladoR4.Versao, ct));
    }

    /// <summary>A primeira permissão da emissão avulsa que o operador não tem (a tela pede a liberação por ela), ou nula.</summary>
    public string? PermissaoParaEmitirVale() => RegrasValeAvulso.PermissoesDaEmissao().FirstOrDefault(p => !Operador.Tem(p));

    /// <summary>A primeira permissão do resgate que o operador não tem, ou nula.</summary>
    public string? PermissaoParaResgatarVale(ValeParaResgate vale)
    {
        ArgumentNullException.ThrowIfNull(vale);
        return RegrasValeAvulso.PermissoesDoResgate(vale.Vencido).FirstOrDefault(p => !Operador.Tem(p));
    }

    /// <summary>A primeira permissão do cancelamento que o operador não tem, ou nula.</summary>
    public string? PermissaoParaCancelarVale() => RegrasValeAvulso.PermissoesDoCancelamento().FirstOrDefault(p => !Operador.Tem(p));

    /// <summary>
    /// Emite o vale-compra avulso (o resumo da classe) e o imprime. Confere de novo o recurso, a venda aberta, as permissões
    /// e as regras (<see cref="RegrasValeAvulso.ValidarEmissao"/>).
    /// </summary>
    public async Task<ResultadoValeAvulso> EmitirValeAvulsoAsync(PedidoValeAvulso pedido, LiberacaoConcedida? liberacao, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(pedido);
        var aberta = await ExigirOperacaoValeAsync(o => o.Emitir, ct);
        ExigirPermissoes(RegrasValeAvulso.PermissoesDaEmissao(), liberacao);
        var lojaId = sessao.Identidade?.LojaId ?? aberta.LojaId;
        var exigeCliente = await configuracoes.ObterDinheiroAsync(ChavesConfiguracao.ValeExigeClienteAcima, lojaId, 0m, ct) ?? 0m;
        var recusa = RegrasValeAvulso.ValidarEmissao(pedido.Valor, pedido.Motivo, pedido.ClienteId, exigeCliente);
        if (recusa != RecusaValeAvulso.Nenhuma)
        {
            throw new RegraNegocioException(RegrasValeAvulso.Mensagem(recusa));
        }

        var avisos = new List<string>();
        if (await ImprimirCreditoPendenteAsync(null, ct) is { } avisoCredito)
        {
            avisos.Add(avisoCredito);
        }

        var dias = await configuracoes.ObterInteiroAsync(ChavesConfiguracao.ValeCompraValidadeDias, lojaId, ChavesConfiguracao.ValeCompraValidadeDiasPadrao, ct);
        var digitos = await configuracoes.ObterBoolAsync(ChavesConfiguracao.ValeExigeConferencia, lojaId, ct) ? ConferenciaVale.Gerar() : null;
        var agora = relogio.Agora;
        var motivo = pedido.Motivo.Trim();
        var novo = new ValeAvulsoNovo(aberta.Id, pedido.Valor, Hoje.AddDays(Math.Max(1, dias)), pedido.ClienteId, digitos, sessao.LojaCodigo, Operador.Id, agora);
        var clienteLocal = await pessoasLocais.EhLocalAsync(pedido.ClienteId, ct);
        var gravado = await repositorioCaixa.EmitirValeAvulsoAsync(novo,
            (g, eventoId) => FabricaEventosVale.ValeEmitido(g.Vale, g.Emissao, aberta.Id, eventoId, clienteLocal),
            g =>
            {
                var descricao = $"Vale avulso {g.Vale.Codigo} de R$ {NumeroBr.Dinheiro(g.Vale.ValorOriginal)} emitido";
                List<RegistroAuditoria> lista = [new("criar", Operador.Id, "vales", g.Vale.Id, descricao, liberacao?.Supervisor.Id, LocalizacaoVales, motivo)];
                if (liberacao is not null)
                {
                    lista.Add(new RegistroAuditoria("liberacao", Operador.Id, "vales", g.Vale.Id, $"{descricao}, liberado por {liberacao.Supervisor.Nome}",
                        liberacao.Supervisor.Id, LocalizacaoVales, liberacao.Motivo));
                }

                return lista;
            },
            ct);
        var vale = gravado.Vale;
        log.LogInformation("Vale avulso {Vale} emitido: R$ {Valor}, evento {Sequencia}", vale.Id, vale.ValorOriginal, gravado.Sequencia);
        var nome = pedido.NomeCliente ?? (pedido.ClienteId is { } id ? (await consultas.ClienteAsync(id, ct))?.Nome : null);
        if (await ImprimirValeAvulsoAsync(vale.Id, vale.Codigo, vale.ValorOriginal, vale.Validade, agora, digitos, nome, ct) is { } avisoVale)
        {
            avisos.Add(avisoVale);
        }

        await sincronizacao.AcordarAsync(ct);
        return new ResultadoValeAvulso(vale.Id, vale.Codigo, vale.ValorOriginal, avisos);
    }

    /// <summary>
    /// Lê o vale para o resgate (a ordem do pagamento, F3-B46): o código conferido; o crédito da troca imediata que ainda
    /// não saiu, recusado (como no cancelamento: ele sairia impresso depois com o valor inteiro); a consulta online (o 404
    /// do vale que este caixa emitiu e a nuvem ainda não tem, numa troca ou avulso, segue pelo espelho); sem resposta, o
    /// espelho (recusa com <c>pdv.vale_exige_online</c>); o bloqueio deste caixa pelos erros nos dígitos; a situação (o
    /// vencido passa, com a permissão de fora do prazo).
    /// </summary>
    public async Task<ValeParaResgate> ConsultarValeResgateAsync(string lido, CancellationToken ct = default)
    {
        await ExigirOperacaoValeAsync(o => o.Resgatar, ct);
        await LiberarReservasDosResgatesConfirmadosAsync(ct);
        var codigo = CodigoDoVale(lido);
        var local = await vales!.AvulsoPorCodigoAsync(codigo, ct);
        if (local is not null && CreditoTrocaPendente?.ValeId == local.Id)
        {
            throw new RegraNegocioException(MensagemCreditoPendente(codigo));
        }

        var (troca, aCaminho) = local is null ? (null, false) : await ValeACaminhoAsync(local.Id, ct);
        var consulta = consultasOnline is null ? ResultadoOnline<RespostaConsultaVale>.SemResposta : await consultasOnline.ConsultarValeAsync(codigo, ct);
        ValeParaResgate lidoVale;
        if (consulta.Recusa is { Status: System.Net.HttpStatusCode.NotFound } && local is not null && aCaminho)
        {
            lidoVale = await ResgateOfflineAsync(local, codigo, troca, aCaminho: true, ct);
        }
        else if (consulta.Recusa is { } recusa)
        {
            throw new RegraNegocioException(recusa.Status == System.Net.HttpStatusCode.NotFound ? $"Vale {codigo} não encontrado." : recusa.Message);
        }
        else if (consulta.Resposta is { } online)
        {
            var disponivel = DinheiroDoProtocolo(online.Disponivel);
            var mesmo = local is not null && local.Id == online.Id;
            var saldo = mesmo ? Math.Min(disponivel, local!.Saldo) : disponivel;
            // A linha local que o caixa cancelou (o vale.cancelado ainda subindo) continua cancelada para este caixa.
            var status = mesmo && local!.Status == StatusVale.Cancelado ? StatusVale.Cancelado : online.Status;
            var vale = new ValeAvulsoNoCaixa(online.Id, online.Codigo, status, saldo,
                DateOnly.ParseExact(online.Validade, "yyyy-MM-dd", CultureInfo.InvariantCulture), local?.TerminalEmissaoId, local?.EmitidoEm);
            lidoVale = new ValeParaResgate(vale, Online: true, online.ExigeConferencia, RegrasValeAvulso.Vencido(vale, Hoje),
                mesmo ? troca : null, null);
        }
        else
        {
            if (local is null)
            {
                throw new RegraNegocioException($"Vale {codigo} não encontrado neste caixa, e sem conexão com a nuvem para consultá-lo.");
            }

            lidoVale = await ResgateOfflineAsync(local, codigo, troca, aCaminho: false, ct);
        }

        await ExigirNaoBloqueadoAsync(lidoVale.Vale.ComoPagamento(), ct);
        if (RegrasVale.Situacao(lidoVale.Vale.ComoPagamento(), Hoje) is not (SituacaoVale.Utilizavel or SituacaoVale.Vencido))
        {
            throw new RegraNegocioException(RegrasValeAvulso.Mensagem(RecusaValeAvulso.ValeInutilizavel, lidoVale.Vale));
        }

        return lidoVale;
    }

    /// <summary>
    /// Resgata <paramref name="valor"/> do vale em dinheiro (o resumo da classe): o valor (≤ saldo, ≤ o dinheiro da gaveta),
    /// as permissões (da situação de agora: a virada do dia desde a leitura pede uma leitura nova), os 4 dígitos (online,
    /// pela reserva da nuvem; offline, contra o espelho, com o limite de erros), a gravação (a utilização e a saída da gaveta,
    /// num commit) e a gaveta aberta.
    /// </summary>
    public async Task<ResultadoValeAvulso> ResgatarValeAsync(
        ValeParaResgate lido, string? digitos, decimal valor, LiberacaoConcedida? liberacao, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(lido);
        var aberta = await ExigirOperacaoValeAsync(o => o.Resgatar, ct);
        var vale = lido.Vale;
        if (CreditoTrocaPendente?.ValeId == vale.Id)
        {
            throw new RegraNegocioException(MensagemCreditoPendente(vale.Codigo));
        }

        if (!lido.Online && await vales!.AvulsoPorCodigoAsync(vale.Codigo, ct) is { } atual)
        {
            // Offline, o saldo estimado de agora (outra operação deste caixa pode ter usado o vale desde a leitura).
            vale = vale with { Saldo = Math.Min(vale.Saldo, atual.Saldo), Status = atual.Status };
        }

        var recusa = RegrasValeAvulso.ValidarResgate(vale, valor, Hoje);
        if (recusa != RecusaValeAvulso.Nenhuma)
        {
            throw new RegraNegocioException(RegrasValeAvulso.Mensagem(recusa, vale));
        }

        // As permissões saem da situação da leitura (a tela já pediu a liberação por ela): se o dia virou desde então e o
        // vale venceu, o resgate pediria pdv.troca.fora_prazo sem que ninguém a tenha conferido (D88).
        if (RegrasValeAvulso.Vencido(vale, Hoje) != lido.Vencido)
        {
            throw new RegraNegocioException($"A validade do vale {vale.Codigo} mudou desde a leitura (o dia virou): leia o vale de novo.");
        }

        ExigirPermissoes(RegrasValeAvulso.PermissoesDoResgate(lido.Vencido), liberacao);

        if (await repositorioCaixa.DinheiroGavetaAsync(aberta.Id, ct) is { } naGaveta && naGaveta < valor)
        {
            throw new RegraNegocioException($"A gaveta tem só R$ {NumeroBr.Dinheiro(naGaveta)} em dinheiro: resgate um valor menor ou faça um reforço antes.");
        }

        var conferencia = string.IsNullOrWhiteSpace(digitos) ? null : digitos.Trim();
        var pagamento = vale.ComoPagamento();
        await ExigirNaoBloqueadoAsync(pagamento, ct);
        var movimentoId = IdGerador.Novo();
        // A reserva pedida à nuvem e não recusada (feita, ou sem resposta e talvez gravada): sai se o resgate não grava.
        var reservaPedida = false;
        if (lido.Online && consultasOnline is not null)
        {
            if (lido.ExigeDigitos && conferencia is null)
            {
                throw new RegraNegocioException(MensagemValeSemDigitos);
            }

            // A reserva da nuvem (SYNC 14.4) confere os 4 dígitos e segura o valor contra outro caixa online até o
            // vale.utilizado chegar; o pagamento_venda_id é o id do movimento de utilização, e a venda, um id novo (não há venda).
            var reserva = await consultasOnline.ReservarValeAsync(
                vale.Id, new RequisicaoReservaVale(IdGerador.Novo(), movimentoId, FormatoProtocolo.Dinheiro(valor), conferencia), IdGerador.Novo(), ct);
            if (reserva.Recusa is { } recusada)
            {
                if (recusada.Codigo == "CONFERENCIA_INVALIDA" && conferencia is not null)
                {
                    await ErroNaConferenciaAsync(pagamento, ct);
                }

                throw new RegraNegocioException(recusada.Message);
            }

            reservaPedida = true;
            if (reserva.Resposta is null)
            {
                // Sem resposta da reserva (a rede caiu entre a consulta e a reserva): segue pelo espelho, como sem internet e
                // como no pagamento (F3-B46): a loja que exige internet recusa, e em qualquer recusa a reserva tentada sai
                // por garantia (a nuvem pode tê-la gravado). Gravado o resgate, ela segue como a feita (abaixo).
                log.LogInformation("Reserva do resgate do vale {Codigo} sem resposta: segue pelo espelho", vale.Codigo);
                try
                {
                    await ExigirValeOnlineDaLojaAsync(aCaminho: lido.TrocaDoVale is not null, ct);
                    await ConferirResgateOfflineAsync(vale, conferencia, ct);
                }
                catch (RegraNegocioException)
                {
                    await LiberarReservaValeAsync(vale.Id, movimentoId, CancellationToken.None);
                    throw;
                }
            }
        }
        else
        {
            await ConferirResgateOfflineAsync(vale, conferencia, ct);
        }

        await vales!.ZerarAsync(vale.Id, ct: ct);
        var auditoria = new List<RegistroAuditoria>();
        if (liberacao is not null)
        {
            auditoria.Add(new RegistroAuditoria("liberacao", Operador.Id, "vales", vale.Id,
                $"Resgate de R$ {NumeroBr.Dinheiro(valor)} do vale {vale.Codigo} em dinheiro, liberado por {liberacao.Supervisor.Nome}",
                liberacao.Supervisor.Id, LocalizacaoVales, liberacao.Motivo));
        }

        var resgate = new ResgateValeNovo(vale.Id, vale.Codigo, valor, aberta.Id, Operador.Id, liberacao?.Supervisor.Id, movimentoId, relogio.Agora);
        ResgateValeGravado gravado;
        try
        {
            gravado = await repositorioCaixa.ResgatarValeAsync(resgate,
                (g, eventoId) => FabricaEventosVale.ValeUtilizado(g.Utilizacao, g.Movimento, vale.Saldo, eventoId, lido.TrocaDoVale),
                auditoria, ct);
        }
        catch
        {
            if (reservaPedida)
            {
                await LiberarReservaValeAsync(vale.Id, movimentoId, CancellationToken.None);
            }

            throw;
        }

        log.LogInformation("Resgate do vale {Vale}: R$ {Valor} em dinheiro, evento {Sequencia}", vale.Id, valor, gravado.Sequencia);
        var avisos = new List<string>();
        if (await gaveta.AbrirNoMovimentoAsync(ct) is { } avisoGaveta)
        {
            avisos.Add(avisoGaveta);
        }

        if (caixa is not null)
        {
            await caixa.AtualizarGavetaAsync(ct);
        }

        if (reservaPedida)
        {
            // A reserva fica até a nuvem confirmar o vale.utilizado (o handler dele não consome reserva): liberada agora, o
            // vale apareceria com o saldo inteiro nos outros caixas online até o evento chegar, e o envio só é agendado (a
            // fila pode estar cheia, a rede pode cair). Sai na leitura de vale seguinte depois da confirmação, ou expira
            // sozinha (10 min contando o valor duas vezes no disponível: o lado conservador).
            _reservasDosResgates.Add(new ReservaDoResgate(vale.Id, movimentoId, gravado.Utilizacao.EventoId!.Value));
        }

        await sincronizacao.AcordarAsync(ct);
        return new ResultadoValeAvulso(vale.Id, vale.Codigo, valor, avisos);
    }

    /// <summary>
    /// Lê o vale para o cancelamento: só o do espelho deste caixa, emitido neste terminal desde a abertura da sessão
    /// (<see cref="RegrasValeAvulso.ValidarCancelamento"/>). Com a nuvem respondendo, o saldo é o menor entre o dela e o
    /// estimado, e o vale que ela já cancelou não se cancela de novo.
    /// </summary>
    public async Task<ValeParaCancelar> ConsultarValeCancelamentoAsync(string lido, CancellationToken ct = default)
    {
        var aberta = await ExigirOperacaoValeAsync(o => o.Cancelar, ct);
        await LiberarReservasDosResgatesConfirmadosAsync(ct);
        var codigo = CodigoDoVale(lido);
        var local = await vales!.AvulsoPorCodigoAsync(codigo, ct)
                    ?? throw new RegraNegocioException(RegrasValeAvulso.Mensagem(RecusaValeAvulso.ForaDaSessao));
        if (CreditoTrocaPendente?.ValeId == local.Id)
        {
            throw new RegraNegocioException(MensagemCreditoPendente(codigo));
        }

        var recusa = RegrasValeAvulso.ValidarCancelamento(local, aberta.TerminalId, aberta.AbertaEm);
        if (recusa != RecusaValeAvulso.Nenhuma)
        {
            throw new RegraNegocioException(RegrasValeAvulso.Mensagem(recusa, local));
        }

        var (vale, aviso) = await ConferirCancelamentoNaNuvemAsync(local, ct);
        var (troca, _) = await ValeACaminhoAsync(vale.Id, ct);
        return new ValeParaCancelar(vale with { Saldo = Math.Max(0m, vale.Saldo) }, troca, aviso);
    }

    /// <summary>O vale em uso agora (a reserva ativa na nuvem): o cancelamento espera (revisão D63 do PR-26).</summary>
    public static string MensagemValeEmUso(string codigo) =>
        $"O vale {codigo} está em uso agora (numa venda aberta ou suspensa, em outro caixa ou neste): tente de novo depois que essa venda terminar.";

    /// <summary>
    /// O cancelamento pela nuvem: o vale que ela já cancelou não se cancela de novo; com reserva ativa (o disponível menor
    /// que o saldo: o vale em uso numa venda aberta ou suspensa de outro caixa, que ainda vai virar uso), o cancelamento é
    /// recusado (revisão D63 do PR-26; README do PDV › decisão 134): cancelar pelo saldo e emitir o substituto daria o
    /// valor duas vezes (a mercadoria no outro caixa e o vale novo). Sem reserva, o saldo é o menor entre o da nuvem e o
    /// estimado. Sem a nuvem, segue a regra de sempre: o estimado pelo caixa, com o aviso (o vale emitido aqui nesta sessão).
    /// </summary>
    private async Task<(ValeAvulsoNoCaixa Vale, string? Aviso)> ConferirCancelamentoNaNuvemAsync(ValeAvulsoNoCaixa vale, CancellationToken ct)
    {
        var consulta = consultasOnline is null ? ResultadoOnline<RespostaConsultaVale>.SemResposta : await consultasOnline.ConsultarValeAsync(vale.Codigo, ct);
        if (consulta.Resposta is { } online && online.Id == vale.Id)
        {
            if (online.Status == StatusVale.Cancelado)
            {
                throw new RegraNegocioException($"Vale {vale.Codigo} já cancelado (no ERP).");
            }

            var saldoNuvem = DinheiroDoProtocolo(online.Saldo);
            if (DinheiroDoProtocolo(online.Disponivel) < saldoNuvem)
            {
                throw new RegraNegocioException(MensagemValeEmUso(vale.Codigo));
            }

            return (vale with { Saldo = Math.Min(vale.Saldo, saldoNuvem) }, null);
        }

        return (vale, consulta.Indisponivel ? $"Sem conexão: saldo estimado pelo caixa, R$ {NumeroBr.Dinheiro(vale.Saldo)}." : null);
    }

    /// <summary>
    /// Cancela o vale lido (o resumo da classe): as permissões, o motivo, a gravação (a linha local cancelada, o movimento
    /// de −saldo e o <c>vale.cancelado</c>, num commit) e as auditorias <c>cancelar</c> e, com a liberação, <c>liberacao</c>.
    /// </summary>
    public async Task<ResultadoValeAvulso> CancelarValeAsync(ValeParaCancelar lido, string motivo, LiberacaoConcedida? liberacao, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(lido);
        var aberta = await ExigirOperacaoValeAsync(o => o.Cancelar, ct);
        ExigirPermissoes(RegrasValeAvulso.PermissoesDoCancelamento(), liberacao);
        var recusa = RegrasValeAvulso.ValidarMotivo(motivo);
        if (recusa != RecusaValeAvulso.Nenhuma)
        {
            throw new RegraNegocioException(RegrasValeAvulso.Mensagem(recusa));
        }

        var vale = lido.Vale;
        if (await vales!.AvulsoPorCodigoAsync(vale.Codigo, ct) is { } atual)
        {
            // O saldo estimado de agora (um pagamento deste caixa desde a leitura).
            vale = vale with { Saldo = Math.Max(0m, Math.Min(vale.Saldo, atual.Saldo)) };
        }

        // A nuvem de novo (a leitura pode ter sido há minutos): a reserva que apareceu desde então recusa, e o saldo dela
        // que baixou vale (o substituto sugerido usa só o que este cancelamento tirou).
        var (conferido, _) = await ConferirCancelamentoNaNuvemAsync(vale, ct);
        vale = vale with { Saldo = Math.Max(0m, conferido.Saldo) };

        var quem = liberacao?.Supervisor.Id ?? Operador.Id;
        var descricao = $"Vale {vale.Codigo} cancelado com saldo de R$ {NumeroBr.Dinheiro(vale.Saldo)}";
        var auditoria = new List<RegistroAuditoria>
        {
            new("cancelar", Operador.Id, "vales", vale.Id, descricao, liberacao?.Supervisor.Id, LocalizacaoVales, motivo.Trim()),
        };
        if (liberacao is not null)
        {
            auditoria.Add(new RegistroAuditoria("liberacao", Operador.Id, "vales", vale.Id, $"{descricao}, liberado por {liberacao.Supervisor.Nome}",
                liberacao.Supervisor.Id, LocalizacaoVales, liberacao.Motivo));
        }

        // O cancelado_por é quem liberou (ou o operador); o envelope e o movimento levam o operador que executou (SYNC 7.3).
        var gravado = await repositorioCaixa.CancelarValeAsync(
            new CancelamentoValeNovo(vale.Id, aberta.Id, quem, motivo.Trim(), vale.Saldo, relogio.Agora, Operador.Id),
            (g, eventoId) => FabricaEventosVale.ValeCancelado(g.Vale, g.Cancelamento, g.SaldoAntes, aberta.Id, Operador.Id, eventoId, lido.TrocaDoVale),
            auditoria, ct);
        log.LogInformation("Vale {Vale} cancelado: saldo R$ {Saldo}, evento {Sequencia}", vale.Id, vale.Saldo, gravado.Sequencia);
        await sincronizacao.AcordarAsync(ct);
        return new ResultadoValeAvulso(vale.Id, vale.Codigo, vale.Saldo, []);
    }

    /// <summary>A operação existe (o recurso anunciado), sem venda aberta e com o caixa aberto: devolve a sessão.</summary>
    private async Task<SessaoCaixaRegistro> ExigirOperacaoValeAsync(Func<OperacoesVale, bool> operacao, CancellationToken ct)
    {
        if (!operacao(await OperacoesValeAsync(ct)))
        {
            throw new RegraNegocioException(MensagemValesIndisponivel);
        }

        if (VendaAberta)
        {
            throw new RegraNegocioException(MensagemValeComVendaAberta);
        }

        return sessao.SessaoCaixa ?? throw new RegraNegocioException(RepositorioCaixa.MensagemSemSessao);
    }

    /// <summary>As permissões que faltam ao operador: sem a liberação, recusa; o supervisor precisa de todas.</summary>
    private void ExigirPermissoes(IReadOnlyList<string> permissoes, LiberacaoConcedida? liberacao)
    {
        var faltam = permissoes.Where(p => !Operador.Tem(p)).ToList();
        if (faltam.Count == 0)
        {
            return;
        }

        if (liberacao is null)
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemSemPermissao);
        }

        if (faltam.FirstOrDefault(p => !liberacao.Supervisor.Tem(p)) is { } negada)
        {
            throw new RegraNegocioException($"Liberação negada: {liberacao.Supervisor.Nome} não tem a permissão {negada}.");
        }
    }

    /// <summary>
    /// O vale do espelho para o resgate sem a nuvem: sem resposta dela (recusa com <c>pdv.vale_exige_online</c>), ou o
    /// <paramref name="aCaminho"/> (o 404 do vale que este caixa emitiu e ela ainda não tem, que só existe aqui).
    /// </summary>
    private async Task<ValeParaResgate> ResgateOfflineAsync(ValeAvulsoNoCaixa local, string codigo, Guid? trocaDoVale, bool aCaminho, CancellationToken ct)
    {
        await ExigirValeOnlineDaLojaAsync(aCaminho, ct);
        var exige = await ExigeDigitosOfflineAsync(local.Id, ct);
        return new ValeParaResgate(local, Online: false, exige, RegrasValeAvulso.Vencido(local, Hoje), trocaDoVale,
            $"Sem conexão: saldo estimado pelo caixa, R$ {NumeroBr.Dinheiro(local.Saldo)} (vale {codigo}).");
    }

    /// <summary>
    /// A loja que exige internet (<c>pdv.vale_exige_online</c>) recusa o vale lido sem a nuvem, salvo o
    /// <paramref name="aCaminho"/>: o vale que este caixa emitiu e a nuvem ainda não tem só existe aqui (nenhum outro caixa
    /// o tem para usar ao mesmo tempo).
    /// </summary>
    private async Task ExigirValeOnlineDaLojaAsync(bool aCaminho, CancellationToken ct)
    {
        if (!aCaminho && sessao.Identidade is { } identidade && await configuracoes.ObterBoolAsync(ChavesConfiguracao.ValeExigeOnline, identidade.LojaId, ct))
        {
            throw new RegraNegocioException(MensagemValeExigeOnline);
        }
    }

    /// <summary>
    /// O vale deste caixa que a nuvem ainda não recebeu: a troca a caminho que o emitiu (a dependência dos eventos dele) e se
    /// ele está a caminho (o <c>troca.registrada</c> dessa troca, ou o <c>vale.emitido</c> da emissão avulsa, pendente,
    /// enviando ou com erro temporário). O recusado pela nuvem não está: o 404 dela continua "não encontrado".
    /// </summary>
    private async Task<(Guid? Troca, bool ACaminho)> ValeACaminhoAsync(Guid valeId, CancellationToken ct)
    {
        if ((await repositorioCaixa.TrocasNaoRefletidasDosValesAsync([valeId], ct)).GetValueOrDefault(valeId) is { ACaminho: true } troca)
        {
            return (troca.TrocaId, true);
        }

        return (null, (await repositorioCaixa.ValesEmitidosNaoRefletidosAsync([valeId], ct)).GetValueOrDefault(valeId));
    }

    /// <summary>
    /// Libera as reservas dos resgates online cujo <c>vale.utilizado</c> a nuvem já confirmou (o saldo dela já desconta o
    /// resgate); a do evento recusado deixa de ser seguida e expira sozinha (o dinheiro saiu: segurar o valor é o lado
    /// conservador). Roda no começo de cada leitura de vale (resgate, cancelamento e pagamento).
    /// </summary>
    private async Task LiberarReservasDosResgatesConfirmadosAsync(CancellationToken ct)
    {
        if (_reservasDosResgates.Count == 0)
        {
            return;
        }

        var (confirmados, rejeitados) = await repositorioCaixa.SituacaoEventosAsync([.. _reservasDosResgates.Select(r => r.EventoId)], ct);
        foreach (var reserva in _reservasDosResgates.Where(r => confirmados.Contains(r.EventoId) || rejeitados.Contains(r.EventoId)).ToList())
        {
            _reservasDosResgates.Remove(reserva);
            if (confirmados.Contains(reserva.EventoId))
            {
                await LiberarReservaValeAsync(reserva.ValeId, reserva.PagamentoVendaId, CancellationToken.None);
            }
        }
    }

    /// <summary>O vale do espelho com o resumo dos dígitos e a loja que exige a conferência.</summary>
    private async Task<bool> ExigeDigitosOfflineAsync(Guid valeId, CancellationToken ct) =>
        await vales!.PorIdAsync(valeId, ct) is { ConferenciaHash: not null }
        && (sessao.Identidade is not { } loja || await configuracoes.ObterBoolAsync(ChavesConfiguracao.ValeExigeConferencia, loja.LojaId, ct));

    /// <summary>Os 4 dígitos conferidos contra o espelho (o erro conta na <c>vales_tentativas</c>); sem resumo, nada a conferir.</summary>
    private async Task ConferirResgateOfflineAsync(ValeAvulsoNoCaixa vale, string? conferencia, CancellationToken ct)
    {
        var espelho = await vales!.PorIdAsync(vale.Id, ct);
        if (espelho is null)
        {
            // O vale só da nuvem (sem resposta da reserva): sem o resumo aqui, o resgate não se confere.
            throw new RegraNegocioException("Sem resposta da nuvem para conferir o vale: tente de novo em instantes.");
        }

        if (!await ExigeDigitosOfflineAsync(vale.Id, ct))
        {
            return;
        }

        if (conferencia is null)
        {
            throw new RegraNegocioException(MensagemValeSemDigitos);
        }

        if (!ConferenciaVale.Conferir(espelho.Codigo, conferencia, espelho.ConferenciaHash))
        {
            await ErroNaConferenciaAsync(vale.ComoPagamento(), ct);
        }
    }

    /// <summary>O vale avulso impresso (o layout do F3-B47 com "VALE-COMPRA"; trabalho <c>vale</c> da fila, D226).</summary>
    private async Task<string?> ImprimirValeAvulsoAsync(
        Guid valeId, string codigo, decimal valor, DateOnly validade, DateTimeOffset emitidoEm, string? digitos, string? cliente, CancellationToken ct)
    {
        var lojaId = sessao.Identidade?.LojaId ?? Guid.Empty;
        var dados = new DadosVale(
            sessao.NomeLoja, LayoutVale.TituloCompra, codigo, valor, valor, validade, emitidoEm, digitos, cliente, Operador.Nome,
            await configuracoes.ObterTextoLivreAsync(ChavesConfiguracao.ValeFraseBloqueio, lojaId, ct),
            await configuracoes.ObterTextoLivreAsync(ChavesConfiguracao.ValeRodape, lojaId, ct));
        return await impressao.ImprimirAsync(RepositorioCaixa.TipoDocumentoVale, valeId, LayoutVale.Gerar(dados, Fuso, impressao.Colunas),
            e => $"Vale {codigo} não impresso ({e}) — ficou na fila: o F7 da Central › 3 Impressora e gaveta imprime de novo, ou Ctrl+T e leia o vale para a 2ª via.",
            ct: ct, pendenteSemImpressora: true,
            semImpressora: $"Sem impressora: o vale {codigo} ficou na fila. Configure a impressora e imprima pelo F7 da Central › 3 Impressora e gaveta, ou Ctrl+T e leia o vale para a 2ª via.");
    }
}
