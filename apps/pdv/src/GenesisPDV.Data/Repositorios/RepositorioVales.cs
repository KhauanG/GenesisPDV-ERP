using System.Globalization;
using System.Text.Json;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Repositorios;

/// <summary>As tentativas da conferência de um vale neste caixa (<c>vales_tentativas</c>, MD 4.4.16; D227).</summary>
public sealed record TentativasVale(int Erros, DateTimeOffset? BloqueadoAte)
{
    public static TentativasVale Nenhuma { get; } = new(0, null);
}

/// <summary>
/// O vale no caixa (PDV 16.11; F3-B46; README › decisão 132): o espelho <c>vales</c>, o saldo estimado da MD 4.5
/// (<c>vales.saldo + Σ movimentos_vale não refletidos</c>, menos o que as vendas abertas deste caixa já lançaram em vale),
/// os movimentos locais da utilização e do estorno e as tentativas da conferência.
/// </summary>
public sealed class RepositorioVales(IDbContextFactory<PdvDbContext> fabrica, IRelogio relogio)
{
    /// <summary>Situações da venda que ainda pode lançar ou tirar pagamento (a reserva local do saldo).</summary>
    private static readonly string[] VendasAbertas = [StatusVenda.EmAndamento, StatusVenda.EmPagamento, StatusVenda.Suspensa];

    /// <summary>O vale do espelho pelo código <c>VC…</c> (já normalizado); nulo se o caixa não o conhece.</summary>
    public async Task<ValeParaPagamento?> PorCodigoAsync(string codigo, CancellationToken ct = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(codigo);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var vale = await db.Set<ValeRegistro>().AsNoTracking().FirstOrDefaultAsync(v => v.Codigo == codigo && v.ExcluidoEm == null, ct);
        return vale is null ? null : await ParaPagamentoAsync(db, vale, ct);
    }

    /// <summary>O vale do espelho pelo id, com o saldo estimado (o cupom e a reimpressão); nulo se o caixa não o conhece.</summary>
    public async Task<ValeParaPagamento?> PorIdAsync(Guid valeId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var vale = await db.Set<ValeRegistro>().AsNoTracking().FirstOrDefaultAsync(v => v.Id == valeId && v.ExcluidoEm == null, ct);
        return vale is null ? null : await ParaPagamentoAsync(db, vale, ct);
    }

    /// <summary>
    /// O vale do espelho para o resgate e o cancelamento no F11 › C (F3-B48): o saldo estimado (MD 4.5), o status (a linha
    /// local já cancelada pelo caixa vale), o terminal de emissão e quando foi emitido; nulo se o caixa não o conhece.
    /// </summary>
    public async Task<ValeAvulsoNoCaixa?> AvulsoPorCodigoAsync(string codigo, CancellationToken ct = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(codigo);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var vale = await db.Set<ValeRegistro>().AsNoTracking().FirstOrDefaultAsync(v => v.Codigo == codigo && v.ExcluidoEm == null, ct);
        if (vale is null)
        {
            return null;
        }

        var (saldo, linha) = await EstimarAsync(db, vale, ct);
        // A linha que o caixa cancelou (vale.cancelado pendente) fica cancelada, mesmo com a adiada mais nova da nuvem.
        var status = vale.Status == StatusVale.Cancelado ? StatusVale.Cancelado : linha.Status;
        return new ValeAvulsoNoCaixa(vale.Id, vale.Codigo, status, saldo, linha.Validade, vale.TerminalEmissaoId, vale.EmitidoEm);
    }

    private static async Task<ValeParaPagamento> ParaPagamentoAsync(PdvDbContext db, ValeRegistro vale, CancellationToken ct)
    {
        var (saldo, linha) = await EstimarAsync(db, vale, ct);
        return new ValeParaPagamento(vale.Id, vale.Codigo, linha.Status, saldo, linha.Validade, vale.ConferenciaHash, Online: false);
    }

    /// <summary>O saldo estimado do vale do espelho (MD 4.5); nulo se o caixa não o conhece.</summary>
    public async Task<decimal?> SaldoEstimadoAsync(Guid valeId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var vale = await db.Set<ValeRegistro>().AsNoTracking().FirstOrDefaultAsync(v => v.Id == valeId && v.ExcluidoEm == null, ct);
        return vale is null ? null : (await EstimarAsync(db, vale, ct)).Saldo;
    }

    /// <summary>A linha do vale que o saldo estimado usa como base: a do espelho ou a adiada já liberada.</summary>
    private sealed record LinhaVale(decimal Saldo, long Versao, string Status, DateOnly Validade);

    /// <summary>
    /// <c>vales.saldo</c> + os movimentos ainda não refletidos (MD 4.5: o evento confirmado só deixa de contar quando a
    /// linha do vale já tem versão maior que a dele ou o cursor do fluxo <c>pessoas</c> passou do fim dele; o rejeitado
    /// continua contando e o descartado no ERP sai) − os pagamentos em vale das vendas abertas deste caixa (o pagamento
    /// ainda sem evento conta como não refletido). O vale emitido aqui (<c>criado_localmente</c>, saldo 0 e versão 0) entra
    /// só pela emissão em <c>movimentos_vale</c>.
    /// <para>
    /// A linha adiada (MD 4.4.12) só entra no espelho na página seguinte do pull, mas o cursor de <c>pessoas</c> já passou
    /// dela quando ela foi adiada: entre a confirmação do evento e essa página, o movimento já é "refletido" pelo cursor e o
    /// espelho ainda tem o saldo de antes, e o estimado subiria pelo valor usado. Por isso, sem evento pendente do vale (a
    /// condição em que o pull a libera), a adiada mais nova que o espelho é a base do estimado (saldo, versão, status e
    /// validade), como se já tivesse entrado. Com evento pendente, a base é o espelho (a adiada pode já conter o movimento
    /// que ainda conta).
    /// </para>
    /// </summary>
    private static async Task<(decimal Saldo, LinhaVale Linha)> EstimarAsync(PdvDbContext db, ValeRegistro vale, CancellationToken ct)
    {
        var cursor = await db.EstadoSincronizacao.AsNoTracking().Where(e => e.Fluxo == "pessoas").Select(e => (long?)e.Cursor).FirstOrDefaultAsync(ct) ?? 0;
        var movimentos = await (
                from m in db.MovimentosVale.AsNoTracking()
                where m.ValeId == vale.Id
                join e in db.EventosSaida.AsNoTracking() on m.EventoId equals e.Id into eventos
                from e in eventos.DefaultIfEmpty()
                select new { m.Valor, Status = e == null ? null : e.Status, VersaoNuvem = e == null ? null : e.VersaoNuvem, VersaoNuvemFim = e == null ? null : e.VersaoNuvemFim, Resultado = e == null ? null : e.Resultado })
            .ToListAsync(ct);
        var linha = new LinhaVale(vale.Saldo, vale.Versao, vale.Status, vale.Validade);
        var adiada = await db.AlteracoesAdiadas.AsNoTracking().FirstOrDefaultAsync(a => a.Tabela == "vales" && a.RegistroId == vale.Id, ct);
        if (adiada is not null && adiada.Versao > vale.Versao && LinhaAdiada(adiada) is { } liberada)
        {
            var doVale = await db.EventosSaida.AsNoTracking().Where(e => e.AgregadoId == vale.Id).Select(e => new { e.Status, e.Resultado }).ToListAsync(ct);
            var pendente = movimentos.Any(m => m.Status is null || Pendente(m.Status, m.Resultado)) || doVale.Any(e => Pendente(e.Status, e.Resultado));
            if (!pendente)
            {
                linha = liberada with { Versao = adiada.Versao, Validade = liberada.Validade == default ? vale.Validade : liberada.Validade };
            }
        }

        var saldo = linha.Saldo;
        foreach (var m in movimentos)
        {
            // O movimento sem evento no outbox (nunca acontece: nasce no mesmo commit) conta como não refletido.
            if (m.Status is null || !(ConsultasVendaLocal.Descartado(m.Resultado) || Refletido(m.Status, m.VersaoNuvem, m.VersaoNuvemFim, linha.Versao, cursor)))
            {
                saldo += m.Valor;
            }
        }

        var emAberto = await (
                from p in db.PagamentosVenda.AsNoTracking()
                join v in db.Vendas.AsNoTracking() on p.VendaId equals v.Id
                where p.ValeId == vale.Id && p.Status == StatusPagamento.Aprovado && VendasAbertas.Contains(v.Status) && v.ExcluidoEm == null
                select p.Valor)
            .ToListAsync(ct);
        return (saldo - emAberto.Sum(), linha);
    }

    /// <summary>
    /// O evento que ainda segura a linha adiada (o mesmo critério do <c>AplicadorPull</c>, SYNC 6.10): a subir, ou recusado e
    /// não descartado no ERP.
    /// </summary>
    private static bool Pendente(string status, string? resultado) =>
        status is StatusEventoSaida.Pendente or StatusEventoSaida.Enviando or StatusEventoSaida.ErroTemporario
        || (status == StatusEventoSaida.Rejeitado && !ConsultasVendaLocal.Descartado(resultado));

    /// <summary>O saldo, o status e a validade da linha adiada (o JSON como o pull a mandou); nula fora do contrato.</summary>
    private static LinhaVale? LinhaAdiada(AlteracaoAdiada adiada)
    {
        try
        {
            using var doc = JsonDocument.Parse(adiada.Linha);
            var raiz = doc.RootElement;
            if (!raiz.TryGetProperty("saldo", out var saldo) || !raiz.TryGetProperty("status", out var status) || status.GetString() is not { } textoStatus)
            {
                return null;
            }

            decimal? valor = saldo.ValueKind switch
            {
                JsonValueKind.Number => saldo.GetDecimal(),
                JsonValueKind.String => decimal.TryParse(saldo.GetString(), NumberStyles.Number, CultureInfo.InvariantCulture, out var d) ? d : null,
                _ => null,
            };
            var validade = raiz.TryGetProperty("validade", out var v) && v.ValueKind == JsonValueKind.String
                           && DateOnly.TryParseExact(v.GetString(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var data)
                ? data
                : default;
            return valor is { } s ? new LinhaVale(s, adiada.Versao, textoStatus, validade) : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>
    /// Os pagamentos em vale gravados aqui cujo <c>venda.finalizada</c> ainda não foi confirmado (a venda aberta ou o evento a
    /// subir), para o <c>reservas_vale_em_uso</c> do heartbeat (SYNC 14.4, 21.1): a nuvem estende as reservas vivas deles,
    /// como o <c>PUT …/em-uso</c> que falhou. O id do pagamento é o da reserva; o do vale lido offline não tem reserva e a
    /// nuvem o ignora.
    /// </summary>
    public static async Task<List<Guid>> ReservasEmUsoAsync(PdvDbContext db, int maximo, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        string[] aSubir = [StatusEventoSaida.Pendente, StatusEventoSaida.Enviando, StatusEventoSaida.ErroTemporario];
        return await (
                from p in db.PagamentosVenda.AsNoTracking()
                join v in db.Vendas.AsNoTracking() on p.VendaId equals v.Id
                where p.ValeId != null && p.Status == StatusPagamento.Aprovado && v.ExcluidoEm == null
                      && (VendasAbertas.Contains(v.Status)
                          || (v.Status == StatusVenda.Finalizada
                              && db.EventosSaida.Any(e => e.Id == v.EventoFinalizacaoId && aSubir.Contains(e.Status))))
                orderby p.CriadoEm
                select p.Id)
            .Take(maximo)
            .ToListAsync(ct);
    }

    /// <summary>
    /// A regra "refletido" da MD 4.5 aplicada à linha do vale (<paramref name="versaoLinha"/>), com a marca da
    /// ressincronização (<see cref="ConsultasVendaLocal.RefletidoNaLinha"/>: a versão negativa guarda o cursor de antes).
    /// </summary>
    public static bool Refletido(string status, long? versaoNuvem, long? versaoNuvemFim, long versaoLinha, long cursorPessoas) =>
        ConsultasVendaLocal.RefletidoNaLinha(status, versaoNuvem, versaoNuvemFim, versaoLinha)
        || (status == StatusEventoSaida.Confirmado && versaoNuvemFim is { } fim && cursorPessoas >= fim);

    /// <summary>
    /// Os movimentos <c>utilizacao</c> (valor negativo) dos pagamentos em vale da venda finalizada, ligados ao evento que
    /// os leva (o <c>venda.finalizada</c> v3), para gravar no mesmo commit da venda.
    /// </summary>
    public static IEnumerable<MovimentoValeRegistro> Utilizacoes(Venda venda, Guid eventoId, DateTimeOffset agora)
    {
        ArgumentNullException.ThrowIfNull(venda);
        return venda.PagamentosEmVale.Select(p => new MovimentoValeRegistro
        {
            Id = IdGerador.Novo(),
            CriadoEm = agora,
            AtualizadoEm = agora,
            ValeId = p.ValeId!.Value,
            Tipo = TipoMovimentoVale.Utilizacao,
            Valor = -p.Valor,
            VendaId = venda.Id,
            PagamentoVendaId = p.Id,
            TerminalId = venda.TerminalId,
            UsuarioId = venda.OperadorId,
            OcorridoEm = venda.FinalizadaEm ?? agora,
            EventoId = eventoId,
        });
    }

    /// <summary>
    /// O <c>estorno_utilizacao</c> (+valor) de cada pagamento em vale estornado com <c>vale_restituido</c> no cancelamento,
    /// só quando a utilização dele está no caixa (sem ela o saldo estimado nunca a descontou), ligado ao
    /// <c>venda.cancelada</c>. Adiciona ao contexto de quem chama (o mesmo commit do cancelamento).
    /// </summary>
    public static async Task AdicionarEstornosAsync(
        PdvDbContext db, Venda venda, IReadOnlyCollection<Guid> pagamentosRestituidos, Guid eventoId, Guid? terminalId, DateTimeOffset agora, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(venda);
        if (pagamentosRestituidos.Count == 0)
        {
            return;
        }

        var utilizacoes = await db.MovimentosVale.AsNoTracking()
            .Where(m => m.Tipo == TipoMovimentoVale.Utilizacao && m.PagamentoVendaId != null && pagamentosRestituidos.Contains(m.PagamentoVendaId.Value))
            .ToListAsync(ct);
        var estornados = await db.MovimentosVale.AsNoTracking()
            .Where(m => m.Tipo == TipoMovimentoVale.EstornoUtilizacao && m.PagamentoVendaId != null && pagamentosRestituidos.Contains(m.PagamentoVendaId.Value))
            .Select(m => m.PagamentoVendaId!.Value)
            .ToListAsync(ct);
        foreach (var u in utilizacoes.Where(u => !estornados.Contains(u.PagamentoVendaId!.Value)))
        {
            db.MovimentosVale.Add(new MovimentoValeRegistro
            {
                Id = IdGerador.Novo(),
                CriadoEm = agora,
                AtualizadoEm = agora,
                ValeId = u.ValeId,
                Tipo = TipoMovimentoVale.EstornoUtilizacao,
                Valor = -u.Valor,
                VendaId = venda.Id,
                PagamentoVendaId = u.PagamentoVendaId,
                TerminalId = terminalId,
                UsuarioId = venda.CanceladaPorId ?? venda.OperadorId,
                OcorridoEm = venda.CanceladaEm ?? agora,
                EventoId = eventoId,
            });
        }
    }

    /// <summary>As tentativas da conferência do vale neste caixa (nenhuma se nunca errou).</summary>
    public async Task<TentativasVale> TentativasAsync(Guid valeId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var t = await db.ValesTentativas.AsNoTracking().FirstOrDefaultAsync(x => x.ValeId == valeId, ct);
        return t is null ? TentativasVale.Nenhuma : new TentativasVale(t.Erros, t.BloqueadoAte);
    }

    /// <summary>
    /// Mais um erro nos 4 dígitos (<see cref="RegrasVale.RegistrarErro"/>), gravado na hora (resiste à reabertura do app).
    /// Devolve as tentativas como ficaram e se este erro bloqueou o vale.
    /// </summary>
    public async Task<(TentativasVale Tentativas, bool Bloqueou)> RegistrarErroAsync(Guid valeId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var agora = relogio.Agora;
        var t = await db.ValesTentativas.FirstOrDefaultAsync(x => x.ValeId == valeId, ct);
        if (t is null)
        {
            t = new ValeTentativa { ValeId = valeId };
            db.ValesTentativas.Add(t);
        }

        var (erros, bloqueadoAte, bloqueou) = RegrasVale.RegistrarErro(t.Erros, t.BloqueadoAte, agora);
        t.Erros = erros;
        t.BloqueadoAte = bloqueadoAte;
        t.AtualizadoEm = agora;
        await db.SaveChangesAsync(ct);
        return (new TentativasVale(erros, bloqueadoAte), bloqueou);
    }

    /// <summary>
    /// O acerto dos 4 dígitos zera a contagem; a liberação de quem tem <c>pdv.troca.realizar</c> tira também o bloqueio.
    /// O acerto não desbloqueia: o vale bloqueado nem chega à conferência.
    /// </summary>
    public async Task ZerarAsync(Guid valeId, bool liberarBloqueio = false, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var t = await db.ValesTentativas.FirstOrDefaultAsync(x => x.ValeId == valeId, ct);
        if (t is null || (!liberarBloqueio && RegrasVale.Bloqueado(t.BloqueadoAte, relogio.Agora)))
        {
            return;
        }

        db.ValesTentativas.Remove(t);
        await db.SaveChangesAsync(ct);
    }
}
