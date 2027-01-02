using System.Globalization;
using System.Text.Json;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Credito;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Repositorios;

/// <summary>
/// A base local do crédito no caixa (Fase 4, F4-B26; SYNC 14.1 e 14.2; MD 4.5; PDV 16.8 e 16.9): a estimativa do crédito em
/// aberto do cliente (o espelho <c>saldos_credito_pessoas</c> mais o que este caixa vendeu a prazo e recebeu e a nuvem ainda
/// não refletiu), a pessoa como a verificação a lê, as parcelas em aberto para o recebimento e as chaves do crédito. Só
/// leitura: a venda a prazo (F4-B27) e o recebimento (F4-B28) gravam pelos repositórios deles.
/// </summary>
public sealed class ConsultasCreditoLocal(IDbContextFactory<PdvDbContext> fabrica)
{
    /// <summary>O agregado do recebimento de crediário no outbox (SYNC 9.25 e 9.26).</summary>
    public const string TipoCrediarioRecebido = "crediario.recebido";

    public const string TipoRecebimentoCancelado = "crediario.recebimento_cancelado";

    /// <summary>A categoria da pessoa que usa o crédito de funcionário (PDV 16.9; <c>pessoas_categorias.categoria</c>).</summary>
    public const string CategoriaFuncionario = "funcionario";

    private const string FluxoPessoas = "pessoas";

    /// <summary>As vendas ainda abertas neste caixa: o pagamento a prazo aprovado nelas já ocupa o limite (como o vale, F3-B46).</summary>
    private static readonly string[] VendasAbertas = [StatusVenda.EmAndamento, StatusVenda.EmPagamento, StatusVenda.Suspensa];

    private static readonly string[] TiposCredito = [TiposFormaCredito.Crediario, TiposFormaCredito.CreditoFuncionario, TiposFormaCredito.Boleto];

    /// <summary>As chaves do crédito em vigor na loja do terminal (loja ?? empresa ?? padrão do catálogo).</summary>
    public async Task<ConfiguracaoCredito> ConfiguracaoAsync(CancellationToken ct = default)
    {
        var lojaId = await LojaAsync(ct);
        var repo = new RepositorioConfiguracoes(fabrica);
        var padrao = ConfiguracaoCredito.Padrao;
        return new ConfiguracaoCredito(
            Math.Clamp(await repo.ObterInteiroAsync(ChavesConfiguracao.DiasBloqueioAtraso, lojaId, padrao.DiasBloqueioAtraso, ct), 0, 3650),
            await repo.ObterBoolAsync(ChavesConfiguracao.CrediarioExigeOnline, lojaId, ct),
            await repo.ObterBoolAsync(ChavesConfiguracao.CrediarioExigeSenhaCliente, lojaId, ct),
            await repo.ObterDinheiroAsync(ChavesConfiguracao.JurosMesPct, lojaId, padrao.JurosMesPct, ct) ?? padrao.JurosMesPct,
            await repo.ObterDinheiroAsync(ChavesConfiguracao.MultaPct, lojaId, padrao.MultaPct, ct) ?? padrao.MultaPct,
            Math.Clamp(await repo.ObterInteiroAsync(ChavesConfiguracao.PrimeiroVencimentoDias, lojaId, padrao.PrimeiroVencimentoDias, ct), 1, 365),
            await repo.ObterDinheiroAsync(ChavesConfiguracao.LimiteCreditoPadrao, lojaId, padrao.LimitePadraoEmpresa, ct) ?? padrao.LimitePadraoEmpresa,
            await repo.ObterDinheiroAsync(ChavesConfiguracao.LimitePadraoClientePdv, lojaId, padrao.LimitePadraoClientePdv, ct) ?? padrao.LimitePadraoClientePdv);
    }

    /// <summary>
    /// A pessoa como a verificação do crédito a lê, pelo id definitivo (o cadastro rápido incorporado e a pessoa fundida
    /// respondem pela canônica): o espelho <c>pessoas</c> (com a categoria <c>funcionario</c> viva), senão o cadastro rápido
    /// deste caixa ainda não confirmado (<see cref="PessoaCredito.CadastroLocal"/>); nula quando o caixa não conhece.
    /// </summary>
    public async Task<PessoaCredito?> PessoaAsync(Guid pessoaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var definitivo = await ConsultasVendaLocal.IdDefinitivoAsync(db, pessoaId, ct);
        return await PessoaAsync(db, pessoaId, definitivo, ct);
    }

    /// <summary>
    /// O id definitivo e o <c>pessoas.senha_hash</c> da pessoa (PDV 16.8 item 5), para a conferência local da senha do
    /// cliente (<c>SenhaClienteLocal</c>, no Sync): o hash nunca sai deste caixa (nem no log nem no outbox); nulo sem
    /// pessoa no espelho (o cadastro rápido não tem senha) ou sem hash.
    /// </summary>
    public async Task<(Guid PessoaId, string? SenhaHash)> SenhaDoClienteAsync(Guid pessoaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var definitivo = await ConsultasVendaLocal.IdDefinitivoAsync(db, pessoaId, ct);
        var hash = await db.Pessoas.AsNoTracking().Where(p => p.Id == definitivo && p.ExcluidoEm == null).Select(p => p.SenhaHash).FirstOrDefaultAsync(ct);
        return (definitivo, string.IsNullOrWhiteSpace(hash) ? null : hash);
    }

    /// <summary>A pessoa é a do usuário (<c>usuarios.pessoa_id</c>, pelo id definitivo): o crédito de funcionário para si mesmo.</summary>
    public async Task<bool> PessoaDoUsuarioAsync(Guid usuarioId, Guid pessoaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var doUsuario = await db.Usuarios.AsNoTracking().Where(u => u.Id == usuarioId).Select(u => u.PessoaId).FirstOrDefaultAsync(ct);
        if (doUsuario is not { } pessoaDoUsuario)
        {
            return false;
        }

        return await ConsultasVendaLocal.IdDefinitivoAsync(db, pessoaDoUsuario, ct) == await ConsultasVendaLocal.IdDefinitivoAsync(db, pessoaId, ct);
    }

    /// <summary>A forma do espelho <c>formas_pagamento</c> como a verificação a lê; nula quando não existe ou foi excluída.</summary>
    public async Task<FormaCredito?> FormaAsync(Guid formaPagamentoId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var f = await db.FormasPagamento.AsNoTracking().FirstOrDefaultAsync(x => x.Id == formaPagamentoId && x.ExcluidoEm == null, ct);
        return f is null
            ? null
            : new FormaCredito(f.Id, f.Descricao, f.TipoForma, f.Ativa, f.UsaPdv, f.APrazo, f.CreditoFuncionario, f.EBoleto, f.PermiteParcelar,
                f.ParcelasMaximo, f.ParcelaValorMinimo);
    }

    /// <summary>
    /// As parcelas em aberto do cliente no espelho <c>parcelas_credito_pessoas</c> (pelo id definitivo), com o início dos
    /// juros, os juros já pagos no período e a multa paga como a nuvem calculou (F4-B22): o recebimento (F4-B28) aloca sobre
    /// elas pelo <see cref="RecebimentoCrediario.Alocar"/>.
    /// </summary>
    public async Task<IReadOnlyList<ParcelaRecebivel>> ParcelasEmAbertoAsync(Guid pessoaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var definitivo = await ConsultasVendaLocal.IdDefinitivoAsync(db, pessoaId, ct);
        var linhas = await db.Set<ParcelaCreditoPessoaRegistro>().AsNoTracking()
            .Where(p => p.PessoaId == definitivo && p.ExcluidoEm == null)
            .ToListAsync(ct);
        return [.. linhas
            .Where(p => p.Saldo > 0m)
            .OrderBy(p => p.Vencimento).ThenBy(p => p.Numero)
            .Select(p => new ParcelaRecebivel(p.ParcelaFinanceiraId, p.Vencimento, p.Saldo, p.Numero, p.InicioJuros, p.JurosPagosPeriodo, p.MultaPaga))];
    }

    /// <summary>
    /// A estimativa do crédito do cliente (MD 4.5; SYNC 14.1 itens 3 a 5), sem reserva online:
    /// <list type="bullet">
    /// <item><b>limite</b>: o <c>pessoas.limite_compras</c> ?? <c>financeiro.limite_credito_padrao</c>, lidos agora (o
    /// <c>saldos_credito_pessoas.limite</c> é o do <c>calculado_em</c>); o cliente do cadastro rápido que a nuvem ainda não
    /// devolveu, <c>pdv.limite_padrao_cliente_pdv</c> (D206; padrão 0 = sem fiado); a pessoa desconhecida, zero;</item>
    /// <item><b>em aberto</b>: o <c>saldo_aberto</c> da linha do saldo + os pagamentos a prazo deste caixa não refletidos (a
    /// venda aberta com o pagamento aprovado também, como o vale) − o principal dos recebimentos de crediário não refletidos
    /// (o recebimento soma ao disponível). A venda ou o recebimento cancelado antes de refletir não conta; o já refletido com
    /// o cancelamento pendente volta (a venda sai do aberto, o recebimento volta a ele).</item>
    /// </list>
    /// "Refletido" = o evento confirmado e (a linha do saldo com a versão acima da <c>versao_nuvem</c> dele, ou o cursor do
    /// fluxo <c>pessoas</c> ≥ <c>versao_nuvem_fim</c>), como o comodato e o vale; o rejeitado continua contando (a venda
    /// aconteceu), o descartado não. O <c>calculado_em</c> (o relógio da nuvem) nunca decide: só alimenta o atraso, contado
    /// no <c>empresa.fuso_horario</c> (<see cref="EstimativaCredito.FusoEmpresa"/>), o fuso da nuvem.
    /// </summary>
    public async Task<EstimativaCredito> EstimativaAsync(Guid pessoaId, CancellationToken ct = default)
    {
        var configuracao = await ConfiguracaoAsync(ct);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var definitivo = await ConsultasVendaLocal.IdDefinitivoAsync(db, pessoaId, ct);
        var grupo = new HashSet<Guid> { pessoaId, definitivo };
        grupo.UnionWith(await db.PessoasLocais.AsNoTracking().Where(l => l.PessoaIdFinal == definitivo).Select(l => l.Id).ToListAsync(ct));
        grupo.UnionWith(await db.Set<PessoaAliasRegistro>().AsNoTracking()
            .Where(a => a.PessoaId == definitivo && a.ExcluidoEm == null).Select(a => a.AliasId).ToListAsync(ct));

        var pessoa = await db.Pessoas.AsNoTracking().FirstOrDefaultAsync(p => p.Id == definitivo, ct);
        var local = pessoa is null && await db.PessoasLocais.AsNoTracking().AnyAsync(l => grupo.Contains(l.Id), ct);
        var (limite, origem) = pessoa switch
        {
            { LimiteCompras: { } proprio } => (proprio, OrigemLimiteCredito.Pessoa),
            not null => (configuracao.LimitePadraoEmpresa, OrigemLimiteCredito.PadraoEmpresa),
            _ when local => (configuracao.LimitePadraoClientePdv, OrigemLimiteCredito.CadastroLocal),
            _ => (0m, OrigemLimiteCredito.Desconhecida),
        };

        var linha = await db.Set<SaldoCreditoPessoaRegistro>().AsNoTracking()
            .Where(s => s.PessoaId == definitivo && s.ExcluidoEm == null)
            .OrderByDescending(s => s.Versao)
            .FirstOrDefaultAsync(ct);
        var versaoLinha = linha?.Versao ?? 0;
        var cursor = await db.EstadoSincronizacao.AsNoTracking().Where(e => e.Fluxo == FluxoPessoas).Select(e => (long?)e.Cursor).FirstOrDefaultAsync(ct) ?? 0;
        bool Refletido(string status, long? versaoNuvem, long? versaoNuvemFim) =>
            ConsultasVendaLocal.RefletidoNaLinha(status, versaoNuvem, versaoNuvemFim, versaoLinha)
            || (status == StatusEventoSaida.Confirmado && versaoNuvemFim is { } fim && cursor >= fim);

        var vendas = await VendasNaoRefletidasAsync(db, grupo, Refletido, ct);
        var recebimentos = await RecebimentosNaoRefletidosAsync(db, grupo, cursor, Refletido, ct);

        // O atraso conta os dias no fuso da empresa, como a nuvem (o crédito é da pessoa em todas as lojas).
        var fusoEmpresa = await db.Set<EmpresaRegistro>().AsNoTracking().Where(x => x.ExcluidoEm == null).Select(x => x.FusoHorario).FirstOrDefaultAsync(ct);
        return new EstimativaCredito(
            definitivo, limite, origem, pessoa?.LimiteCompras, linha?.SaldoAberto ?? 0m, vendas, recebimentos,
            linha?.SaldoVencido ?? 0m, linha?.MaiorAtrasoDias ?? 0, linha?.CalculadoEm, versaoLinha,
            string.IsNullOrWhiteSpace(fusoEmpresa) ? DiaOperacional.FusoPadrao : fusoEmpresa);
    }

    /// <summary>
    /// Os pagamentos a prazo deste caixa para as pessoas do grupo que a linha do saldo ainda não tem (pela tabela local
    /// <c>pagamentos_venda</c>, a <c>pessoa_id</c> do pagamento, como a nuvem lança: <c>venda.ts</c> da integração). A forma
    /// de crédito é pelas marcas do espelho (<c>a_prazo</c>, <c>credito_funcionario</c>, <c>e_boleto</c>, a
    /// <c>FORMA_DE_CREDITO</c> da API) e, sem a forma no espelho, pelo <c>tipo_forma</c> gravado.
    /// </summary>
    private static async Task<decimal> VendasNaoRefletidasAsync(
        PdvDbContext db, HashSet<Guid> grupo, Func<string, long?, long?, bool> refletido, CancellationToken ct)
    {
        var ids = grupo.Select(g => (Guid?)g).ToList();
        var pagamentos = await (
                from p in db.PagamentosVenda.AsNoTracking()
                join v in db.Vendas.AsNoTracking() on p.VendaId equals v.Id
                join f in db.FormasPagamento.AsNoTracking() on p.FormaPagamentoId equals f.Id into formas
                from f in formas.DefaultIfEmpty()
                where ids.Contains(p.PessoaId) && v.ExcluidoEm == null
                      && (p.Status == StatusPagamento.Aprovado || p.Status == StatusPagamento.Estornado)
                      && (f != null ? f.APrazo || f.CreditoFuncionario || f.EBoleto : TiposCredito.Contains(p.TipoForma))
                select new { p.Valor, p.Status, VendaId = v.Id, VendaStatus = v.Status, v.EventoFinalizacaoId })
            .ToListAsync(ct);
        if (pagamentos.Count == 0)
        {
            return 0m;
        }

        var eventosIds = pagamentos.Where(p => p.EventoFinalizacaoId is not null).Select(p => p.EventoFinalizacaoId!.Value).Distinct().ToList();
        var finalizacoes = await db.EventosSaida.AsNoTracking()
            .Where(e => eventosIds.Contains(e.Id))
            .Select(e => new { e.Id, e.Status, e.VersaoNuvem, e.VersaoNuvemFim, e.Resultado })
            .ToDictionaryAsync(e => e.Id, ct);
        var vendasIds = pagamentos.Select(p => p.VendaId).Distinct().ToList();
        var cancelamentos = (await db.EventosSaida.AsNoTracking()
                .Where(e => e.Tipo == "venda.cancelada" && vendasIds.Contains(e.AgregadoId))
                .Select(e => new { e.AgregadoId, e.Status, e.VersaoNuvem, e.VersaoNuvemFim, e.Resultado })
                .ToListAsync(ct))
            .Where(c => !ConsultasVendaLocal.Descartado(c.Resultado))
            .GroupBy(c => c.AgregadoId)
            .ToDictionary(g => g.Key, g => g.First());

        var total = 0m;
        foreach (var p in pagamentos)
        {
            if (VendasAbertas.Contains(p.VendaStatus))
            {
                // A venda aberta: só o pagamento aprovado (o removido com Del fica cancelado e não entra aqui).
                total += p.Status == StatusPagamento.Aprovado ? p.Valor : 0m;
                continue;
            }

            if (p.EventoFinalizacaoId is not { } eventoId || !finalizacoes.TryGetValue(eventoId, out var f) || ConsultasVendaLocal.Descartado(f.Resultado))
            {
                // Cancelada antes de concluir (sem o venda.finalizada) ou a finalização descartada no ERP: não houve crédito.
                continue;
            }

            var refletida = refletido(f.Status, f.VersaoNuvem, f.VersaoNuvemFim);
            if (!cancelamentos.TryGetValue(p.VendaId, out var c))
            {
                total += refletida ? 0m : p.Valor;
            }
            else if (refletida && !refletido(c.Status, c.VersaoNuvem, c.VersaoNuvemFim))
            {
                // Já no saldo da nuvem e cancelada aqui: o cancelamento ainda não refletido tira o valor do aberto.
                total -= p.Valor;
            }
        }

        return total;
    }

    /// <summary>
    /// O principal dos recebimentos de crediário deste caixa para as pessoas do grupo que a linha do saldo ainda não tem
    /// (os <c>crediario.recebido</c> do outbox, Σ <c>parcelas[].valor_principal</c>: os juros e a multa não abatem o saldo),
    /// menos os já refletidos com o <c>crediario.recebimento_cancelado</c> ainda pendente (o cancelamento devolve o valor ao
    /// aberto). Nenhum dos dois é gerado pelo caixa antes do F4-B28: até lá, zero.
    /// </summary>
    private static async Task<decimal> RecebimentosNaoRefletidosAsync(
        PdvDbContext db, HashSet<Guid> grupo, long cursor, Func<string, long?, long?, bool> refletido, CancellationToken ct)
    {
        var cancelamentos = (await db.EventosSaida.AsNoTracking()
                .Where(e => e.Tipo == TipoRecebimentoCancelado)
                .Select(e => new { e.AgregadoId, e.Status, e.VersaoNuvem, e.VersaoNuvemFim, e.Resultado })
                .ToListAsync(ct))
            .Where(c => !ConsultasVendaLocal.Descartado(c.Resultado))
            .GroupBy(c => c.AgregadoId)
            .ToDictionary(g => g.Key, g => g.First());
        var pendentes = cancelamentos.Values.Where(c => !refletido(c.Status, c.VersaoNuvem, c.VersaoNuvemFim)).Select(c => c.AgregadoId).ToList();

        // Pré-filtro no SQL (como o comodato): o recebido confirmado com versao_nuvem_fim até o cursor já está refletido e nem
        // é lido, a não ser que o cancelamento dele ainda esteja pendente.
        var recebidos = await db.EventosSaida.AsNoTracking()
            .Where(e => e.Tipo == TipoCrediarioRecebido
                        && (e.Status != StatusEventoSaida.Confirmado || e.VersaoNuvemFim == null || e.VersaoNuvemFim > cursor
                            || pendentes.Contains(e.AgregadoId)))
            .Select(e => new { e.AgregadoId, e.Status, e.VersaoNuvem, e.VersaoNuvemFim, e.Payload, e.Resultado })
            .ToListAsync(ct);

        var total = 0m;
        foreach (var r in recebidos.Where(r => !ConsultasVendaLocal.Descartado(r.Resultado)))
        {
            if (PrincipalDoPayload(r.Payload, grupo) is not { } principal)
            {
                continue;
            }

            var jaRefletido = refletido(r.Status, r.VersaoNuvem, r.VersaoNuvemFim);
            if (!cancelamentos.TryGetValue(r.AgregadoId, out var c))
            {
                total += jaRefletido ? 0m : principal;
            }
            else if (jaRefletido && !refletido(c.Status, c.VersaoNuvem, c.VersaoNuvemFim))
            {
                total -= principal;
            }
        }

        return total;
    }

    /// <summary>O principal do <c>crediario.recebido</c> (Σ <c>valor_principal</c>) quando a pessoa é do grupo; nulo senão.</summary>
    private static decimal? PrincipalDoPayload(string payload, HashSet<Guid> grupo)
    {
        using var doc = JsonDocument.Parse(payload);
        if (!doc.RootElement.TryGetProperty("recebimentos_crediario", out var r) || r.ValueKind != JsonValueKind.Object
            || !r.TryGetProperty("pessoa_id", out var p) || p.ValueKind != JsonValueKind.String
            || !Guid.TryParse(p.GetString(), out var pessoa) || !grupo.Contains(pessoa)
            || !r.TryGetProperty("parcelas", out var parcelas) || parcelas.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        var soma = 0m;
        foreach (var l in parcelas.EnumerateArray())
        {
            if (l.TryGetProperty("valor_principal", out var v))
            {
                soma += v.ValueKind == JsonValueKind.String ? decimal.Parse(v.GetString()!, CultureInfo.InvariantCulture) : v.GetDecimal();
            }
        }

        return soma;
    }

    private static async Task<PessoaCredito?> PessoaAsync(PdvDbContext db, Guid pessoaId, Guid definitivo, CancellationToken ct)
    {
        var pessoa = await db.Pessoas.AsNoTracking().FirstOrDefaultAsync(p => p.Id == definitivo, ct);
        if (pessoa is not null)
        {
            var funcionario = await db.Set<PessoaCategoriaRegistro>().AsNoTracking()
                .AnyAsync(c => c.PessoaId == definitivo && c.Categoria == CategoriaFuncionario && c.ExcluidoEm == null, ct);
            return new PessoaCredito(definitivo, pessoa.Nome, pessoa.Ativa, pessoa.ExcluidoEm is not null, pessoa.CpfCnpj, funcionario,
                pessoa.BloqueadaCredito, CadastroLocal: false);
        }

        var local = await db.PessoasLocais.AsNoTracking()
            .Where(l => l.Id == pessoaId || l.Id == definitivo || l.PessoaIdFinal == definitivo)
            .OrderBy(l => l.Id == pessoaId ? 0 : 1)
            .FirstOrDefaultAsync(ct);
        return local is null
            ? null
            : new PessoaCredito(definitivo, local.Nome, Ativa: true, Excluida: false, local.CpfCnpj, Funcionario: false, BloqueadaCredito: false,
                CadastroLocal: true);
    }

    private async Task<Guid> LojaAsync(CancellationToken ct)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.IdentidadeTerminal.AsNoTracking().Select(i => (Guid?)i.LojaId).FirstOrDefaultAsync(ct) ?? Guid.Empty;
    }
}
