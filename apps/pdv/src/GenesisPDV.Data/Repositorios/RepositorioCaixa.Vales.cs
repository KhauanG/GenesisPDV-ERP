using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Repositorios;

/// <summary>
/// O vale avulso que o F11 › C emite (F3-B48): o código sai de <c>sequencias_locais['vale']</c> dentro do commit, como o da
/// troca (F3-B47), e o resumo dos 4 dígitos é calculado ali, sobre o código final; os dígitos ficam só com quem chama.
/// </summary>
/// <param name="Conferencia">Os 4 dígitos (<see cref="ConferenciaVale.Gerar"/>); nulo com <c>pdv.vale_exige_conferencia</c> desligada.</param>
/// <param name="LojaCodigo">O código da loja do terminal (o <c>LL</c> do <c>VC…</c>).</param>
public sealed record ValeAvulsoNovo(
    Guid SessaoCaixaId, decimal Valor, DateOnly Validade, Guid? PessoaId, string? Conferencia, int LojaCodigo, Guid OperadorId, DateTimeOffset OcorridoEm);

/// <summary>O vale avulso como ficou gravado: a linha local (<c>criado_localmente</c>) e a emissão ligada ao evento.</summary>
public sealed record ValeAvulsoGravado(ValeRegistro Vale, MovimentoValeRegistro Emissao, long Sequencia);

/// <summary>
/// O crédito dos cascos devolvidos em vale (F11 › V destino <c>vale</c>; F3-B49; D86): a devolução (o casco e a
/// quantidade) e o vale-compra do valor já calculado pelo serviço (quantidade × preço atual do casco), com o código saído de
/// <c>sequencias_locais['vale']</c> dentro do commit, como o avulso.
/// </summary>
/// <param name="PessoaId">O cliente da devolução e do vale (nulo sem cliente).</param>
/// <param name="Conferencia">Os 4 dígitos; nulo com <c>pdv.vale_exige_conferencia</c> desligada.</param>
public sealed record CascosEmValeNovo(
    Guid SessaoCaixaId, Guid ProdutoVasilhameId, decimal Quantidade, decimal Valor, DateOnly Validade, Guid? PessoaId, string? Conferencia,
    int LojaCodigo, Guid OperadorId, DateTimeOffset OcorridoEm);

/// <summary>O crédito dos cascos gravado: a devolução (destino <c>vale</c>), o vale local e a emissão, os dois ligados ao evento.</summary>
public sealed record CascosEmValeGravado(MovimentoVasilhameRegistro Movimento, ValeRegistro Vale, MovimentoValeRegistro Emissao, long Sequencia);

/// <summary>O resgate do saldo em dinheiro (F3-B48): o vale, o valor que sai da gaveta e quem liberou.</summary>
/// <param name="MovimentoValeId">O id do movimento <c>utilizacao</c> (o serviço o gera antes, para a reserva online).</param>
public sealed record ResgateValeNovo(
    Guid ValeId, string Codigo, decimal Valor, Guid SessaoCaixaId, Guid OperadorId, Guid? AutorizadoPorId, Guid MovimentoValeId, DateTimeOffset OcorridoEm);

/// <summary>O resgate gravado: a utilização (negativa, ligada ao evento) e a saída <c>devolucao_troca</c> da gaveta.</summary>
public sealed record ResgateValeGravado(MovimentoValeRegistro Utilizacao, MovimentoCaixaRegistro Movimento, long Sequencia);

/// <summary>O cancelamento do vale deste terminal na sessão aberta (F3-B48), com o saldo que o caixa enxergava.</summary>
/// <param name="CanceladoPorId">Quem liberou, ou o operador (<c>vales.cancelado_por_id</c>).</param>
/// <param name="OperadorId">O operador que executou (o <c>usuario_id</c> do movimento <c>cancelamento</c>, SYNC 7.3).</param>
public sealed record CancelamentoValeNovo(
    Guid ValeId, Guid SessaoCaixaId, Guid CanceladoPorId, string Motivo, decimal SaldoAntes, DateTimeOffset OcorridoEm, Guid OperadorId);

/// <summary>O cancelamento gravado: a linha local do vale já cancelada e o movimento de −saldo (nulo com o saldo zerado).</summary>
public sealed record CancelamentoValeGravado(ValeRegistro Vale, MovimentoValeRegistro? Cancelamento, decimal SaldoAntes, long Sequencia);

public sealed partial class RepositorioCaixa
{
    /// <summary><c>vales.origem_tipo</c> do vale avulso (o do caixa e o do ERP; o do caixa tem o terminal de emissão).</summary>
    public const string OrigemValeAvulso = "manual";

    /// <summary>O tipo do vale avulso (SYNC 9.17: o vale-compra; o vale-troca é só o da troca).</summary>
    public const string TipoValeAvulso = "vale_compra";

    /// <summary>
    /// Grava a emissão avulsa (F11 › C; SYNC 9.17; F3-B48) num commit só: o vale local (<c>criado_localmente</c>, saldo 0 e
    /// versão 0, MD 4.5; <c>origem_tipo = 'manual'</c>, sem origem), a emissão em <c>movimentos_vale</c> ligada ao evento, o
    /// <c>vale.emitido</c> (montado por <paramref name="evento"/> com o id que recebe) e a auditoria (montada com o código, que só
    /// existe aqui).
    /// </summary>
    public async Task<ValeAvulsoGravado> EmitirValeAvulsoAsync(
        ValeAvulsoNovo novo,
        Func<ValeAvulsoGravado, Guid, EventoParaOutbox> evento,
        Func<ValeAvulsoGravado, IReadOnlyList<RegistroAuditoria>>? auditoria = null,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(novo);
        ArgumentNullException.ThrowIfNull(evento);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var sessao = await ExigirSessaoAsync(db, novo.SessaoCaixaId, ct);
        var eventoId = IdGerador.Novo();
        var (vale, emissao) = await NovoValeCompraAsync(
            db, sessao, novo.LojaCodigo, novo.Valor, novo.Validade, novo.PessoaId, novo.Conferencia, novo.OperadorId, novo.OcorridoEm, eventoId, ct);
        var parcial = new ValeAvulsoGravado(vale, emissao, 0);
        var paraOutbox = evento(parcial, eventoId);
        if (paraOutbox.Id != eventoId)
        {
            throw new InvalidOperationException("O vale.emitido tem de usar o id que liga a emissão ao evento.");
        }

        var gravado = await _gravador.GravarAsync(db, paraOutbox, ct);
        AdicionarAuditoria(db, auditoria?.Invoke(parcial), sessao.Id);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return parcial with { Sequencia = gravado.Sequencia };
    }

    /// <summary>
    /// Grava o crédito dos cascos devolvidos em vale (F11 › V; SYNC 9.26; F3-B49; D86) num commit só: a devolução em
    /// <c>movimentos_vasilhame</c> com destino <c>vale</c> e o <c>vale_id</c>, o vale-compra local (o mesmo do avulso:
    /// <c>origem_tipo = 'manual'</c>, sem origem, <c>criado_localmente</c>, saldo 0 e versão 0, MD 4.5; a ligação com a
    /// devolução é o <c>vale_id</c> dela), a emissão ligada ao evento, o <c>vasilhame.movimentado</c> v2 (montado por
    /// <paramref name="evento"/> com o id que recebe) e a auditoria (montada com o código, que só existe aqui). O vale
    /// entra no <c>total_vales_emitidos</c> do resumo como o avulso (<see cref="ValesAvulsosDaSessaoAsync"/>).
    /// </summary>
    public async Task<CascosEmValeGravado> RegistrarCascosEmValeAsync(
        CascosEmValeNovo novo,
        Func<CascosEmValeGravado, Guid, EventoParaOutbox> evento,
        Func<CascosEmValeGravado, IReadOnlyList<RegistroAuditoria>>? auditoria = null,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(novo);
        ArgumentNullException.ThrowIfNull(evento);
        if (novo.Quantidade <= 0m || novo.Valor <= 0m)
        {
            throw new InvalidOperationException("O crédito dos cascos é de cascos e de um valor positivos.");
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var sessao = await ExigirSessaoAsync(db, novo.SessaoCaixaId, ct);
        var eventoId = IdGerador.Novo();
        var (vale, emissao) = await NovoValeCompraAsync(
            db, sessao, novo.LojaCodigo, novo.Valor, novo.Validade, novo.PessoaId, novo.Conferencia, novo.OperadorId, novo.OcorridoEm, eventoId, ct);
        var movimento = new MovimentoVasilhameRegistro
        {
            Id = IdGerador.Novo(),
            SessaoCaixaId = sessao.Id,
            LojaId = sessao.LojaId,
            CaixaId = sessao.CaixaId,
            TerminalId = sessao.TerminalId,
            OperadorId = novo.OperadorId,
            PessoaId = novo.PessoaId,
            ProdutoVasilhameId = novo.ProdutoVasilhameId,
            Quantidade = novo.Quantidade,
            Destino = DestinoVasilhameVale,
            ValeId = vale.Id,
            OcorridoEm = novo.OcorridoEm,
        };
        Carimbar(movimento);
        db.MovimentosVasilhame.Add(movimento);
        var parcial = new CascosEmValeGravado(movimento, vale, emissao, 0);
        var paraOutbox = evento(parcial, eventoId);
        if (paraOutbox.Id != eventoId)
        {
            throw new InvalidOperationException("O vasilhame.movimentado tem de usar o id que liga a emissão do vale ao evento.");
        }

        var gravado = await _gravador.GravarAsync(db, paraOutbox, ct);
        AdicionarAuditoria(db, auditoria?.Invoke(parcial), sessao.Id);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return parcial with { Sequencia = gravado.Sequencia };
    }

    /// <summary>O destino da devolução de cascos com o crédito em vale (F3-B49).</summary>
    public const string DestinoVasilhameVale = "vale";

    /// <summary>O tipo do evento da devolução de cascos no outbox (o <c>FabricaEventosCaixa</c> do Sync).</summary>
    public const string TipoEventoVasilhame = "vasilhame.movimentado";

    /// <summary>
    /// O vale-compra local do caixa (o avulso do F11 › C e o crédito dos cascos do F11 › V) e a emissão do valor original
    /// ligada ao <paramref name="eventoId"/>, já no contexto: o código sai de <c>sequencias_locais['vale']</c> (no commit de
    /// quem chama) e o resumo dos 4 dígitos é calculado sobre ele.
    /// </summary>
    private async Task<(ValeRegistro Vale, MovimentoValeRegistro Emissao)> NovoValeCompraAsync(
        PdvDbContext db, SessaoCaixaRegistro sessao, int lojaCodigo, decimal valor, DateOnly validade, Guid? pessoaId, string? conferencia,
        Guid operadorId, DateTimeOffset ocorridoEm, Guid eventoId, CancellationToken ct)
    {
        var agora = relogio.Agora;
        var codigo = CodigoVale.MontarVale(lojaCodigo, sessao.NumeroCaixa, await ProximoValeAsync(db, ct));
        var vale = new ValeRegistro
        {
            Id = IdGerador.Novo(),
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 0,
            CriadoLocalmente = true,
            Codigo = codigo,
            Tipo = TipoValeAvulso,
            PessoaId = pessoaId,
            LojaEmissaoId = sessao.LojaId,
            TerminalEmissaoId = sessao.TerminalId,
            ValorOriginal = valor,
            Saldo = 0m,
            Validade = validade,
            Status = StatusVale.Ativo,
            OrigemTipo = OrigemValeAvulso,
            OrigemId = null,
            ConferenciaHash = conferencia is { } digitos ? ConferenciaVale.Resumir(codigo, digitos) : null,
            EmitidoEm = ocorridoEm,
            EmitidoPorId = operadorId,
        };
        db.Set<ValeRegistro>().Add(vale);
        var emissao = new MovimentoValeRegistro
        {
            Id = IdGerador.Novo(),
            CriadoEm = agora,
            AtualizadoEm = agora,
            ValeId = vale.Id,
            Tipo = TipoMovimentoVale.Emissao,
            Valor = valor,
            TerminalId = sessao.TerminalId,
            UsuarioId = operadorId,
            OcorridoEm = ocorridoEm,
            EventoId = eventoId,
        };
        db.MovimentosVale.Add(emissao);
        return (vale, emissao);
    }

    /// <summary>
    /// Grava o resgate do saldo em dinheiro (SYNC 9.17; F3-B48) num commit só: o movimento <c>utilizacao</c> (−valor, sem
    /// venda, pagamento nem troca) ligado ao evento, a saída <c>devolucao_troca</c> da gaveta (sem <c>troca_id</c>, com quem
    /// autorizou), o <c>vale.utilizado</c> e a auditoria. O vale que o espelho não tem (lido online) fica só com o
    /// movimento: <c>movimentos_vale</c> não tem chave estrangeira para <c>vales</c> (a nuvem tem o vale).
    /// </summary>
    public async Task<ResgateValeGravado> ResgatarValeAsync(
        ResgateValeNovo resgate,
        Func<ResgateValeGravado, Guid, EventoParaOutbox> evento,
        IReadOnlyList<RegistroAuditoria>? auditoria = null,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(resgate);
        ArgumentNullException.ThrowIfNull(evento);
        if (resgate.Valor <= 0m)
        {
            throw new InvalidOperationException("O resgate do vale é de um valor positivo.");
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var sessao = await ExigirSessaoAsync(db, resgate.SessaoCaixaId, ct);
        var agora = relogio.Agora;
        var eventoId = IdGerador.Novo();
        var utilizacao = new MovimentoValeRegistro
        {
            Id = resgate.MovimentoValeId,
            CriadoEm = agora,
            AtualizadoEm = agora,
            ValeId = resgate.ValeId,
            Tipo = TipoMovimentoVale.Utilizacao,
            Valor = -resgate.Valor,
            TerminalId = sessao.TerminalId,
            UsuarioId = resgate.OperadorId,
            OcorridoEm = resgate.OcorridoEm,
            EventoId = eventoId,
        };
        db.MovimentosVale.Add(utilizacao);
        var movimento = new MovimentoCaixaRegistro
        {
            Id = IdGerador.Novo(),
            SessaoCaixaId = sessao.Id,
            LojaId = sessao.LojaId,
            CaixaId = sessao.CaixaId,
            NumeroCaixa = sessao.NumeroCaixa,
            TerminalId = sessao.TerminalId,
            Tipo = TipoMovimentoCaixa.DevolucaoTroca,
            Valor = resgate.Valor,
            OperadorId = resgate.OperadorId,
            OcorridoEm = resgate.OcorridoEm,
            AutorizadoPorId = resgate.AutorizadoPorId,
            Observacao = $"Resgate do vale {resgate.Codigo}",
        };
        Carimbar(movimento);
        db.MovimentosCaixa.Add(movimento);
        var parcial = new ResgateValeGravado(utilizacao, movimento, 0);
        var paraOutbox = evento(parcial, eventoId);
        if (paraOutbox.Id != eventoId)
        {
            throw new InvalidOperationException("O vale.utilizado tem de usar o id que liga a utilização ao evento.");
        }

        var gravado = await _gravador.GravarAsync(db, paraOutbox, ct);
        AdicionarAuditoria(db, auditoria, sessao.Id);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return parcial with { Sequencia = gravado.Sequencia };
    }

    /// <summary>
    /// Grava o cancelamento do vale (SYNC 9.17; F3-B48) num commit só: a linha local do vale passa a <c>cancelado</c> com as
    /// colunas de cancelamento (o pull a adia enquanto o evento estiver pendente, MD 4.4.12), o movimento
    /// <c>cancelamento</c> de −<see cref="CancelamentoValeNovo.SaldoAntes"/> ligado ao evento (nenhum com o saldo zerado), o
    /// <c>vale.cancelado</c> e a auditoria. Confere de novo, dentro da transação, a sessão aberta e a regra do cancelamento
    /// (o vale emitido neste terminal desde a abertura dela, ainda não cancelado).
    /// </summary>
    public async Task<CancelamentoValeGravado> CancelarValeAsync(
        CancelamentoValeNovo cancelamento,
        Func<CancelamentoValeGravado, Guid, EventoParaOutbox> evento,
        IReadOnlyList<RegistroAuditoria>? auditoria = null,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(cancelamento);
        ArgumentNullException.ThrowIfNull(evento);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var sessao = await ExigirSessaoAsync(db, cancelamento.SessaoCaixaId, ct);
        var vale = await db.Set<ValeRegistro>().FirstOrDefaultAsync(v => v.Id == cancelamento.ValeId && v.ExcluidoEm == null, ct)
                   ?? throw new RegraNegocioException(RegrasValeAvulso.Mensagem(RecusaValeAvulso.ForaDaSessao));
        var noCaixa = new ValeAvulsoNoCaixa(vale.Id, vale.Codigo, vale.Status, cancelamento.SaldoAntes, vale.Validade, vale.TerminalEmissaoId, vale.EmitidoEm);
        var recusa = RegrasValeAvulso.ValidarCancelamento(noCaixa, sessao.TerminalId, sessao.AbertaEm);
        if (recusa != RecusaValeAvulso.Nenhuma)
        {
            throw new RegraNegocioException(RegrasValeAvulso.Mensagem(recusa, noCaixa));
        }

        var agora = relogio.Agora;
        var eventoId = IdGerador.Novo();
        vale.Status = StatusVale.Cancelado;
        vale.CanceladoEm = cancelamento.OcorridoEm;
        vale.CanceladoPorId = cancelamento.CanceladoPorId;
        vale.MotivoCancelamento = cancelamento.Motivo.Trim();
        vale.AtualizadoEm = agora;
        MovimentoValeRegistro? movimento = null;
        if (cancelamento.SaldoAntes != 0m)
        {
            movimento = new MovimentoValeRegistro
            {
                Id = IdGerador.Novo(),
                CriadoEm = agora,
                AtualizadoEm = agora,
                ValeId = vale.Id,
                Tipo = TipoMovimentoVale.Cancelamento,
                Valor = -cancelamento.SaldoAntes,
                TerminalId = sessao.TerminalId,
                UsuarioId = cancelamento.OperadorId,
                OcorridoEm = cancelamento.OcorridoEm,
                EventoId = eventoId,
            };
            db.MovimentosVale.Add(movimento);
        }

        var parcial = new CancelamentoValeGravado(vale, movimento, cancelamento.SaldoAntes, 0);
        var paraOutbox = evento(parcial, eventoId);
        if (paraOutbox.Id != eventoId)
        {
            throw new InvalidOperationException("O vale.cancelado tem de usar o id que liga o movimento ao evento.");
        }

        var gravado = await _gravador.GravarAsync(db, paraOutbox, ct);
        AdicionarAuditoria(db, auditoria, sessao.Id);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return parcial with { Sequencia = gravado.Sequencia };
    }

    /// <summary>O tipo do evento da emissão avulsa no outbox (o <c>FabricaEventosVale</c> do Sync).</summary>
    public const string TipoEventoValeEmitido = "vale.emitido";

    /// <summary>
    /// Os vales avulsos emitidos aqui cujo <c>vale.emitido</c> a nuvem <b>ainda não tem</b> (a subir: pendente, enviando,
    /// erro temporário; ou recusado e não descartado no ERP), por vale: verdadeiro = a caminho. Como a troca do vale
    /// (<see cref="TrocasNaoRefletidasDosValesAsync"/>): a venda paga com ele declara o vale como dependência (SYNC 8.5), e o
    /// 404 da consulta online só passa ao espelho com o evento a caminho (F3-B48). O vale do crédito dos cascos (F3-B49)
    /// conta pelo <c>vasilhame.movimentado</c> da devolução que aponta para ele (a nuvem o registra como entidade do evento).
    /// </summary>
    public async Task<IReadOnlyDictionary<Guid, bool>> ValesEmitidosNaoRefletidosAsync(IReadOnlyCollection<Guid> valeIds, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(valeIds);
        if (valeIds.Count == 0)
        {
            return new Dictionary<Guid, bool>();
        }

        var ids = valeIds.Distinct().ToList();
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linhas = await (
                from v in db.Set<ValeRegistro>().AsNoTracking()
                join e in db.EventosSaida.AsNoTracking() on v.Id equals e.AgregadoId
                where ids.Contains(v.Id) && v.OrigemTipo == OrigemValeAvulso && v.CriadoLocalmente && e.Tipo == TipoEventoValeEmitido
                select new { Vale = v.Id, e.Status, e.Resultado })
            .ToListAsync(ct);
        // O crédito dos cascos (F3-B49): o vale sobe no `vasilhame.movimentado` da devolução que aponta para ele (o
        // agregado do evento é o movimento; a nuvem registra o vale como entidade dele, SYNC 8.5).
        linhas.AddRange(await (
                from m in db.MovimentosVasilhame.AsNoTracking()
                join e in db.EventosSaida.AsNoTracking() on m.Id equals e.AgregadoId
                where m.ValeId != null && ids.Contains(m.ValeId.Value) && m.Destino == DestinoVasilhameVale && e.Tipo == TipoEventoVasilhame
                select new { Vale = m.ValeId!.Value, e.Status, e.Resultado })
            .ToListAsync(ct));
        return linhas.Where(l => NaoRefletido(l.Status, l.Resultado))
            .GroupBy(l => l.Vale)
            .ToDictionary(g => g.Key, g => ACaminho(g.First().Status));
    }

    /// <summary>Os eventos destes ids que a nuvem já confirmou (aplicou) e os que ela recusou (o caixa para de esperar por eles).</summary>
    public async Task<(IReadOnlySet<Guid> Confirmados, IReadOnlySet<Guid> Rejeitados)> SituacaoEventosAsync(IReadOnlyCollection<Guid> eventoIds, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(eventoIds);
        if (eventoIds.Count == 0)
        {
            return (new HashSet<Guid>(), new HashSet<Guid>());
        }

        var ids = eventoIds.Distinct().ToList();
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linhas = await db.EventosSaida.AsNoTracking()
            .Where(e => ids.Contains(e.Id) && (e.Status == StatusEventoSaida.Confirmado || e.Status == StatusEventoSaida.Rejeitado))
            .Select(e => new { e.Id, e.Status })
            .ToListAsync(ct);
        return (linhas.Where(l => l.Status == StatusEventoSaida.Confirmado).Select(l => l.Id).ToHashSet(),
            linhas.Where(l => l.Status == StatusEventoSaida.Rejeitado).Select(l => l.Id).ToHashSet());
    }

    /// <summary>
    /// O vale avulso emitido no terminal da sessão enquanto ela estava aberta (dentro de [<paramref name="de"/>,
    /// <paramref name="ate"/>), no resumo diário) e não cancelado nela: a soma do valor original; e os vales cancelados
    /// na sessão (o avulso e o da troca), que saem da soma do resumo (F3-B48).
    /// </summary>
    private static async Task<(decimal Avulsos, HashSet<Guid> Cancelados)> ValesAvulsosDaSessaoAsync(
        PdvDbContext db, Guid sessaoCaixaId, DateTimeOffset? de, DateTimeOffset? ate, CancellationToken ct)
    {
        var sessao = await db.SessoesCaixa.AsNoTracking().Where(s => s.Id == sessaoCaixaId)
            .Select(s => new { s.TerminalId, s.AbertaEm, s.FechadaEm })
            .FirstOrDefaultAsync(ct);
        if (sessao is null)
        {
            return (0m, []);
        }

        var inicio = de is { } d && d > sessao.AbertaEm ? d : sessao.AbertaEm;
        var fim = (ate, sessao.FechadaEm) switch
        {
            ({ } a, { } f) => a < f ? a : f,
            ({ } a, null) => a,
            (null, { } f) => f,
            _ => (DateTimeOffset?)null,
        };
        var cancelados = (await db.Set<ValeRegistro>().AsNoTracking()
                .Where(v => v.TerminalEmissaoId == sessao.TerminalId && v.CanceladoEm != null && v.EmitidoEm >= sessao.AbertaEm
                            && v.CanceladoEm >= inicio && (fim == null || v.CanceladoEm < fim))
                .Select(v => v.Id)
                .ToListAsync(ct))
            .ToHashSet();
        var avulsos = await db.Set<ValeRegistro>().AsNoTracking()
            .Where(v => v.OrigemTipo == OrigemValeAvulso && v.TerminalEmissaoId == sessao.TerminalId && v.ExcluidoEm == null
                        && v.EmitidoEm >= inicio && (fim == null || v.EmitidoEm < fim))
            .Select(v => new { v.Id, v.ValorOriginal })
            .ToListAsync(ct);
        return (avulsos.Where(v => !cancelados.Contains(v.Id)).Sum(v => v.ValorOriginal), cancelados);
    }
}
