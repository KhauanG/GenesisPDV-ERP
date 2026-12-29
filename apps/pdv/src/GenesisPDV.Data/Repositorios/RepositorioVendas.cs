using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Outbox;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Repositorios;

/// <summary>
/// Venda no SQLite: cada operação é um commit antes de a tela mudar (PDV 32.3); a finalização grava venda e evento do
/// outbox no mesmo commit (ADR-08), pelo <see cref="GravadorOutbox"/> (Fase 1C, C9): envelope com a hora corrigida, o
/// operador, a sessão e a dependência dela, e <c>vendas.relogio_confiavel</c> igual ao do envelope (T5). Sem gravador
/// (testes do Data), o relógio do envelope é o <paramref name="relogio"/>, sem desvio.
/// </summary>
public sealed class RepositorioVendas(IDbContextFactory<PdvDbContext> fabrica, IRelogio relogio, GravadorOutbox? gravador = null) : IRepositorioVendas
{
    private readonly GravadorOutbox _gravador = gravador ?? new GravadorOutbox(new RelogioOutboxLocal(relogio));

    /// <summary>
    /// Mensagem da recusa de nova venda com o terminal em desativação ou desativado (SYNC 3.8): a partir do commit do
    /// <c>desativando</c>, nenhum número de venda é reservado.
    /// </summary>
    public const string MensagemTerminalDesativando = "Terminal em desativação pelo ERP: novas vendas não são permitidas.";

    /// <summary>
    /// A venda é da sessão de caixa aberta neste terminal (Fase 1C, C11a; SYNC 8.5): a venda de uma sessão fechada
    /// subiria dependendo de um <c>caixa.fechado</c> já aplicado, e a nuvem a aceitaria fora do fechamento contado.
    /// </summary>
    public const string MensagemSessaoDaVendaFechada =
        "A sessão de caixa desta venda não está mais aberta neste terminal: abra o caixa de novo e refaça a venda.";

    public async Task<long> ReservarNumeroVendaAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // Conferido dentro da transação da reserva (SYNC 3.8): o `desativando` gravado pelo ciclo online vale já.
        if (await db.IdentidadeTerminal.AsNoTracking().AnyAsync(i => i.Status != StatusIdentidade.Ativo, ct))
        {
            throw new RegraNegocioException(MensagemTerminalDesativando);
        }

        // Modo restaurado (SYNC 22.1; C17): restaurado e sem o handshake online, a primeira reserva salta +1000.
        await Backup.SaltoNumeracao.AplicarOfflineSePendenteAsync(db, relogio.Agora, ct);
        var numero = await ProximoValorAsync(db, SequenciaLocal.Venda, ct);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return numero;
    }

    public Task SalvarEmAndamentoAsync(Venda venda, RegistroAuditoria? auditoria = null, CancellationToken ct = default) =>
        SalvarEmAndamentoAsync(venda, auditoria is null ? [] : [auditoria], ct);

    public async Task SalvarEmAndamentoAsync(Venda venda, IReadOnlyList<RegistroAuditoria> auditoria, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(venda);
        ArgumentNullException.ThrowIfNull(auditoria);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await GravarAsync(db, venda, ct);
        await GravarSnapshotsAsync(db, venda, ct);
        foreach (var registro in auditoria)
        {
            AdicionarAuditoria(db, registro, venda.SessaoCaixaId);
        }

        var estado = await ObterEstadoOperacaoAsync(db, ct);
        estado.VendaAtualId = venda.Aberta ? venda.Id : null;
        estado.TipoPrecoAntesParcelado = venda.Aberta ? venda.TipoPrecoAntesParcelado : null;
        estado.OperadorId = venda.OperadorId;
        estado.Modo = venda.Status == StatusVenda.EmPagamento ? "pagamento" : "balcao";
        estado.AtualizadoEm = relogio.Agora;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
    }

    public async Task<Venda?> ObterVendaAtualAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var estado = await db.EstadoOperacao.AsNoTracking().FirstOrDefaultAsync(ct);
        if (estado?.VendaAtualId is not { } id)
        {
            return null;
        }

        var registro = await CarregarAsync(db, id, rastrear: false, ct);
        if (registro is null || !StatusVenda.Aberta(registro.Status))
        {
            return null;
        }

        var liberacoes = await LiberacoesAsync(db, id, ct);
        return MapeadorVenda.ParaDominio(
            registro, liberacoes, await CobrancasAsync(db, id, ct), await FormasAsync(db, registro, ct),
            await CascosDescontadosAsync(db, id, ct), await GeladosAsync(db, id, ct), estado.TipoPrecoAntesParcelado,
            await LimiteValorLiberadoAteAsync(db, id, liberacoes, ct), await CascosEmprestadosAsync(db, id, ct),
            await OrcamentoAsync(db, id, ct), await ItensOrcamentoAsync(db, id, ct));
    }

    public async Task<Venda?> ObterAsync(Guid id, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var registro = await CarregarAsync(db, id, rastrear: false, ct);
        if (registro is null)
        {
            return null;
        }

        // O tipo do F8 de antes do parcelado (F3-B18) só existe para a venda atual (estado_operacao).
        var estado = await db.EstadoOperacao.AsNoTracking().FirstOrDefaultAsync(ct);
        var liberacoes = await LiberacoesAsync(db, id, ct);
        return MapeadorVenda.ParaDominio(
            registro, liberacoes, await CobrancasAsync(db, id, ct), await FormasAsync(db, registro, ct),
            await CascosDescontadosAsync(db, id, ct), await GeladosAsync(db, id, ct),
            estado?.VendaAtualId == id ? estado.TipoPrecoAntesParcelado : null,
            await LimiteValorLiberadoAteAsync(db, id, liberacoes, ct), await CascosEmprestadosAsync(db, id, ct),
            await OrcamentoAsync(db, id, ct), await ItensOrcamentoAsync(db, id, ct));
    }

    public async Task<long> EncerrarAsync(
        Venda venda, EventoParaOutbox? evento, RegistroAuditoria? auditoria = null, CancellationToken ct = default,
        IReadOnlyList<EventoParaOutbox>? seguintes = null)
    {
        ArgumentNullException.ThrowIfNull(venda);
        if (venda.Aberta)
        {
            throw new InvalidOperationException("Só venda finalizada ou cancelada é encerrada.");
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // Só com evento: o cancelamento sem evento (venda fora da sessão aberta, T13) tira a venda da tela mesmo com a
        // sessão dela fechada, em vez de prender o caixa.
        if (evento is not null && venda.SessaoCaixaId is { } sessaoId
            && !await db.SessoesCaixa.AsNoTracking().AnyAsync(s => s.Id == sessaoId && s.Status != StatusSessaoCaixa.Fechada && s.ExcluidoEm == null, ct))
        {
            throw new RegraNegocioException(MensagemSessaoDaVendaFechada);
        }

        await GravarAsync(db, venda, ct);
        AdicionarAuditoria(db, auditoria, venda.SessaoCaixaId);

        // Venda encerrada não é mais recuperada: o snapshot da primeira inclusão já não é necessário, nem a marca da
        // suspensão (a suspensa cancelada pela lista, F3-B23).
        await db.ProdutosVendaSnapshot.Where(s => s.VendaId == venda.Id).ExecuteDeleteAsync(ct);
        await db.VendasSuspensas.Where(s => s.VendaId == venda.Id).ExecuteDeleteAsync(ct);
        long sequencia = 0;
        if (evento is not null)
        {
            var gravado = await _gravador.GravarAsync(db, evento, ct);
            sequencia = gravado.Sequencia;
            // T5: a venda finalizada sem hora confiável fica marcada (a nuvem lê o mesmo do envelope).
            db.Vendas.Local.Single(v => v.Id == venda.Id).RelogioConfiavel = gravado.Hora.Confiavel;
            // F3-B46 (MD 4.3, 4.5): a utilização de cada pagamento em vale, ligada ao `venda.finalizada` v3 que a leva, para o
            // saldo estimado do vale até a nuvem refletir.
            if (venda.Status == StatusVenda.Finalizada)
            {
                db.MovimentosVale.AddRange(RepositorioVales.Utilizacoes(venda, evento.Id, relogio.Agora));
            }

            foreach (var seguinte in seguintes ?? [])
            {
                await _gravador.GravarAsync(db, seguinte, ct);
            }

            // F3-B63 (PDV 24.1): o orçamento importado fica convertido no espelho já no commit da venda; a linha que descer
            // antes de a nuvem aplicar a conversão espera em `alteracoes_adiadas` (AplicadorPull), sem desfazê-la.
            if (venda.Status == StatusVenda.Finalizada && venda.OrcamentoId is { } orcamentoId
                && await db.Set<OrcamentoRegistro>().FirstOrDefaultAsync(o => o.Id == orcamentoId, ct) is { } orcamento)
            {
                orcamento.Status = "convertido";
                orcamento.VendaId = venda.Id;
                orcamento.ConvertidoEm = venda.FinalizadaEm;
                orcamento.ReservadoTerminalId = null;
                orcamento.ReservadoAte = null;
            }
        }

        var estado = await ObterEstadoOperacaoAsync(db, ct);
        if (estado.VendaAtualId == venda.Id)
        {
            estado.VendaAtualId = null;
            estado.TipoPrecoAntesParcelado = null;
        }

        estado.Modo = "balcao";
        estado.AtualizadoEm = relogio.Agora;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return sequencia;
    }

    public async Task EncerrarComoOrcamentoAsync(
        Venda venda, NovoOrcamento orcamento, EventoParaOutbox evento, RegistroAuditoria auditoria, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(venda);
        ArgumentNullException.ThrowIfNull(orcamento);
        ArgumentNullException.ThrowIfNull(evento);
        ArgumentNullException.ThrowIfNull(auditoria);
        if (venda.Status != StatusVenda.EmAndamento)
        {
            throw new InvalidOperationException("Só a venda em andamento vira orçamento.");
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        if (venda.SessaoCaixaId is { } sessaoId
            && !await db.SessoesCaixa.AsNoTracking().AnyAsync(s => s.Id == sessaoId && s.Status != StatusSessaoCaixa.Fechada && s.ExcluidoEm == null, ct))
        {
            throw new RegraNegocioException(MensagemSessaoDaVendaFechada);
        }

        await GravarAsync(db, venda, ct);
        var agora = relogio.Agora;
        // O encerramento sem venda (PDV 24.2; o precedente da decisão 110): o status fica o da nuvem (em andamento), e o
        // `excluido_em` a tira do fechamento, do resumo, do F12, do backup e da tela recuperada; nada dela sobe.
        db.Vendas.Local.Single(v => v.Id == venda.Id).ExcluidoEm = agora;
        await db.ProdutosVendaSnapshot.Where(s => s.VendaId == venda.Id).ExecuteDeleteAsync(ct);
        await db.VendasSuspensas.Where(s => s.VendaId == venda.Id).ExecuteDeleteAsync(ct);
        // A linha do orçamento importado e tirado da venda (TeveOrcamento) sai no GravarAsync; a nova entra depois dele.
        await db.SaveChangesAsync(ct);
        db.VendasOrcamento.Add(new VendaOrcamentoLocal
        {
            VendaId = venda.Id,
            OrcamentoId = orcamento.Id,
            Codigo = string.Empty,
            DescontoValor = orcamento.DescontoValor,
            BaseValorTotal = orcamento.Itens.Sum(i => i.ValorTotal),
            Vencido = false,
            DescontoOrcamento = 0m,
            RegistradoEm = agora,
        });

        // A linha local do espelho (MD 4.2): versão 0 e criada localmente, até o pull trazer a da nuvem (o evento ainda
        // pendente adia a linha que descer, F3-B46); o código fica pendente até o resultado do evento.
        db.Set<OrcamentoRegistro>().Add(MapeadorVenda.ParaLinha(orcamento, ConsultasVendaLocal.CodigoOrcamentoPendente, evento.UsuarioId, agora));
        db.Set<ItemOrcamentoRegistro>().AddRange(orcamento.Itens.Select(i => MapeadorVenda.ParaLinha(orcamento.Id, i, agora)));
        await _gravador.GravarAsync(db, evento, ct);
        AdicionarAuditoria(db, auditoria, venda.SessaoCaixaId);

        var estado = await ObterEstadoOperacaoAsync(db, ct);
        if (estado.VendaAtualId == venda.Id)
        {
            estado.VendaAtualId = null;
            estado.TipoPrecoAntesParcelado = null;
        }

        estado.Modo = "balcao";
        estado.AtualizadoEm = agora;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
    }

    /// <summary>"0 = não deixa suspender" (<c>pdv.limite_venda_em_aberto</c>, D15 = F3-Q27 (A)).</summary>
    public const string MensagemSuspensaoDesligada =
        "Suspender venda está desligado nesta loja (ERP › Configurações › PDV › Limite de vendas em aberto = 0).";

    /// <summary>A outra venda aberta na tela impede a recuperação (a suspensa voltaria por cima dela).</summary>
    public const string MensagemOutraVendaNaTela = "Finalize, suspenda ou cancele a venda atual antes de recuperar outra.";

    /// <summary>
    /// PDV 29.3: "Limite de vendas em aberto (3) atingido — recupere ou cancele uma". <paramref name="tecla"/> é a de
    /// <c>recuperar_venda</c> no mapa da loja (F3-B13: o ERP a troca ou a desliga), que só a tela conhece; nula, a
    /// mensagem sai sem a dica.
    /// </summary>
    public static string MensagemLimiteSuspensas(int limite, string? tecla = null) =>
        $"Limite de vendas em aberto ({limite}) atingido — recupere ou cancele uma" + (tecla is null ? "." : $" ({tecla}).");

    public async Task SuspenderAsync(
        Venda venda, Guid suspensaPorId, int? limite, IReadOnlyList<RegistroAuditoria>? auditoria, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(venda);
        if (!venda.Suspensa)
        {
            throw new InvalidOperationException("Só a venda suspensa (Venda.Suspender) é gravada como suspensa.");
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        if (limite is { } maximo)
        {
            if (maximo <= 0)
            {
                throw new RegraNegocioException(MensagemSuspensaoDesligada);
            }

            // Contado no mesmo commit: duas suspensões seguidas não passam do limite.
            var outras = await db.Vendas.AsNoTracking()
                .CountAsync(v => v.Status == StatusVenda.Suspensa && v.ExcluidoEm == null && v.Id != venda.Id, ct);
            if (outras >= maximo)
            {
                throw new LimiteSuspensasException(maximo);
            }
        }

        await GravarAsync(db, venda, ct);
        var linha = await db.VendasSuspensas.FirstOrDefaultAsync(l => l.VendaId == venda.Id, ct);
        if (linha is null)
        {
            db.VendasSuspensas.Add(new VendaSuspensaLocal { VendaId = venda.Id, SuspensaEm = relogio.Agora, SuspensaPorId = suspensaPorId });
        }
        else
        {
            linha.SuspensaEm = relogio.Agora;
            linha.SuspensaPorId = suspensaPorId;
        }

        foreach (var registro in auditoria ?? [])
        {
            AdicionarAuditoria(db, registro, venda.SessaoCaixaId);
        }

        var estado = await ObterEstadoOperacaoAsync(db, ct);
        if (estado.VendaAtualId == venda.Id)
        {
            estado.VendaAtualId = null;
            estado.TipoPrecoAntesParcelado = null;
        }

        estado.Modo = "balcao";
        estado.AtualizadoEm = relogio.Agora;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
    }

    public async Task RecuperarSuspensaAsync(Venda venda, RegistroAuditoria? auditoria, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(venda);
        if (!venda.Aberta)
        {
            throw new InvalidOperationException("Só a venda recuperada (Venda.Recuperar) volta à tela.");
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var status = await db.Vendas.AsNoTracking().Where(v => v.Id == venda.Id).Select(v => v.Status).FirstOrDefaultAsync(ct);
        if (status != StatusVenda.Suspensa)
        {
            throw new RegraNegocioException($"A venda {venda.NumeroExibicao} não está mais suspensa.");
        }

        var estado = await ObterEstadoOperacaoAsync(db, ct);
        if (estado.VendaAtualId is { } atual && atual != venda.Id
            && await db.Vendas.AsNoTracking().AnyAsync(v => v.Id == atual && (v.Status == StatusVenda.EmAndamento || v.Status == StatusVenda.EmPagamento), ct))
        {
            throw new RegraNegocioException(MensagemOutraVendaNaTela);
        }

        await GravarAsync(db, venda, ct);
        await db.VendasSuspensas.Where(l => l.VendaId == venda.Id).ExecuteDeleteAsync(ct);
        AdicionarAuditoria(db, auditoria, venda.SessaoCaixaId);
        estado.VendaAtualId = venda.Id;
        estado.TipoPrecoAntesParcelado = null;
        estado.OperadorId = venda.OperadorId;
        estado.Modo = "balcao";
        estado.AtualizadoEm = relogio.Agora;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
    }

    public async Task<IReadOnlyList<VendaSuspensaResumo>> SuspensasAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linhas = await db.Vendas.AsNoTracking()
            .Where(v => v.Status == StatusVenda.Suspensa && v.ExcluidoEm == null)
            .Select(v => new
            {
                v.Id,
                v.Numero,
                v.NumeroExibicao,
                v.Total,
                v.QtdItens,
                v.OperadorId,
                v.SessaoCaixaId,
                v.AtualizadoEm,
                v.CpfCnpjNota,
                Local = db.VendasSuspensas.Where(l => l.VendaId == v.Id).Select(l => new { l.SuspensaEm, l.SuspensaPorId }).FirstOrDefault(),
                TemPagamento = db.PagamentosVenda.Any(p => p.VendaId == v.Id && (p.Status == StatusPagamento.Aprovado || p.Status == StatusPagamento.Pendente)),
            })
            .ToListAsync(ct);
        return linhas
            .Select(v => new VendaSuspensaResumo(
                v.Id, v.Numero, v.NumeroExibicao, v.Total, v.QtdItens, v.OperadorId, v.SessaoCaixaId,
                v.Local?.SuspensaEm ?? v.AtualizadoEm, v.Local?.SuspensaPorId, v.CpfCnpjNota, v.TemPagamento))
            .OrderBy(v => v.SuspensaEm)
            .ThenBy(v => v.Numero)
            .ToList();
    }

    public async Task<IReadOnlyList<ProdutoRegistrado>> ObterSnapshotsAsync(Guid vendaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linhas = await db.ProdutosVendaSnapshot.AsNoTracking().Where(s => s.VendaId == vendaId).ToListAsync(ct);
        return linhas.Select(l => new ProdutoRegistrado(SnapshotProdutoJson.Desserializar(l.Dados), l.PromocaoVigente)).ToList();
    }

    /// <summary>Snapshot da primeira inclusão de cada produto (PDV 11.3): grava os novos e os que mudaram (embalagem lida depois).</summary>
    private async Task GravarSnapshotsAsync(PdvDbContext db, Venda venda, CancellationToken ct)
    {
        if (!venda.Aberta)
        {
            return;
        }

        var gravados = await db.ProdutosVendaSnapshot.Where(s => s.VendaId == venda.Id).ToDictionaryAsync(s => s.ProdutoId, ct);
        foreach (var (produtoId, registrado) in venda.Snapshots)
        {
            var dados = SnapshotProdutoJson.Serializar(registrado.Produto);
            if (gravados.TryGetValue(produtoId, out var linha))
            {
                if (linha.Dados != dados || linha.PromocaoVigente != registrado.PromocaoVigente)
                {
                    linha.Dados = dados;
                    linha.PromocaoVigente = registrado.PromocaoVigente;
                }

                continue;
            }

            db.ProdutosVendaSnapshot.Add(new ProdutoVendaSnapshot
            {
                VendaId = venda.Id,
                ProdutoId = produtoId,
                PromocaoVigente = registrado.PromocaoVigente,
                Dados = dados,
                RegistradoEm = relogio.Agora,
            });
        }
    }

    /// <param name="sessaoCaixaId">A sessão da venda (o <c>sessao_caixa_id</c> do registro no lote de auditoria, 9.22).</param>
    private void AdicionarAuditoria(PdvDbContext db, RegistroAuditoria? auditoria, Guid? sessaoCaixaId)
    {
        if (auditoria is null)
        {
            return;
        }

        db.LogAuditoriaLocal.Add(new LogAuditoriaLocal
        {
            Id = IdGerador.Novo(),
            OcorridoEm = relogio.Agora,
            UsuarioId = auditoria.UsuarioId,
            AutorizadoPorId = auditoria.AutorizadoPorId,
            Acao = auditoria.Acao,
            Entidade = auditoria.Entidade,
            RegistroId = auditoria.RegistroId,
            Localizacao = auditoria.Localizacao,
            Descricao = auditoria.Descricao,
            Motivo = auditoria.Motivo,
            Antes = auditoria.Antes,
            Depois = auditoria.Depois,
            SessaoCaixaId = sessaoCaixaId,
        });
    }

    private async Task GravarAsync(PdvDbContext db, Venda venda, CancellationToken ct)
    {
        var registro = await CarregarAsync(db, venda.Id, rastrear: true, ct);
        if (registro is null)
        {
            registro = new VendaRegistro();
            MapeadorVenda.CopiarPara(venda, registro, relogio.Agora);
            db.Vendas.Add(registro);
        }
        else
        {
            // A suspensa (F3-B23) muda de novo na recuperação e no cancelamento dela; finalizada e cancelada, nunca.
            if (!StatusVenda.Aberta(registro.Status) && registro.Status != StatusVenda.Suspensa)
            {
                throw new InvalidOperationException($"Venda {registro.NumeroExibicao} já está {registro.Status} e é imutável.");
            }

            var itensAntes = registro.Itens.Select(i => i.Id).ToHashSet();
            var pagamentosAntes = registro.Pagamentos.Select(p => p.Id).ToHashSet();
            MapeadorVenda.CopiarPara(venda, registro, relogio.Agora);
            foreach (var novo in registro.Itens.Where(i => !itensAntes.Contains(i.Id)))
            {
                db.ItensVenda.Add(novo);
            }

            foreach (var novo in registro.Pagamentos.Where(p => !pagamentosAntes.Contains(p.Id)))
            {
                db.PagamentosVenda.Add(novo);
            }
        }

        // Liberação é só acréscimo (a desfeita no Core nunca chegou a ser gravada): grava as que ainda não estão.
        var gravadas = (await db.LiberacoesVenda.Where(l => l.VendaId == venda.Id).Select(l => l.Id).ToListAsync(ct)).ToHashSet();
        foreach (var liberacao in venda.Liberacoes.Where(l => !gravadas.Contains(l.Id)))
        {
            db.LiberacoesVenda.Add(MapeadorVenda.ParaLinha(venda.Id, liberacao));
        }

        // Cascos descontados (C11c): espelham a lista do Core — a quantidade muda, e o desconto tirado (quantidade 0) sai.
        var cascos = await db.CascosDescontadosVenda.Where(c => c.VendaId == venda.Id).ToDictionaryAsync(c => c.ProdutoVasilhameId, ct);
        foreach (var casco in venda.CascosDescontados)
        {
            if (cascos.Remove(casco.ProdutoVasilhameId, out var linha))
            {
                linha.Quantidade = casco.Quantidade;
                linha.PrecoUnitario = casco.PrecoUnitario;
                linha.Descricao = casco.Descricao;
                continue;
            }

            db.CascosDescontadosVenda.Add(MapeadorVenda.ParaLinha(venda.Id, casco));
        }

        db.CascosDescontadosVenda.RemoveRange(cascos.Values);

        // Cascos emprestados em comodato (F3-B40): espelham a lista do Core pelo id — a quantidade muda, e o desfeito sai. A
        // venda que nunca teve empréstimo não tem linha (nem consulta a tabela).
        if (venda.TeveCascosEmprestados)
        {
            var emprestados = await db.CascosEmprestadosVenda.Where(c => c.VendaId == venda.Id).ToDictionaryAsync(c => c.Id, ct);
            foreach (var emprestado in venda.CascosEmprestados)
            {
                if (emprestados.Remove(emprestado.Id, out var linha))
                {
                    linha.Quantidade = emprestado.Quantidade;
                    linha.ValorReferencia = emprestado.ValorReferencia;
                    linha.SaldoLiberadoAte = emprestado.SaldoLiberadoAte;
                    continue;
                }

                db.CascosEmprestadosVenda.Add(MapeadorVenda.ParaLinha(venda.Id, emprestado));
            }

            db.CascosEmprestadosVenda.RemoveRange(emprestados.Values);
        }

        // O orçamento importado (F3-B63): a linha da venda e as dos itens espelham o Core; a venda que nunca teve orçamento
        // não tem linha (nem consulta as tabelas).
        if (venda.TeveOrcamento)
        {
            await GravarOrcamentoAsync(db, venda, ct);
        }

        // A marca do gelado (F3-B18): espelha os itens gelados — o acréscimo muda com o Alt+G, e o gelado tirado sai.
        var gelados = await db.ItensVendaGelados.Where(g => g.VendaId == venda.Id).ToDictionaryAsync(g => g.ItemVendaId, ct);
        foreach (var item in venda.Itens.Where(i => i.Gelado))
        {
            if (gelados.Remove(item.Id, out var linha))
            {
                linha.AcrescimoUnitario = item.AcrescimoGelada;
                continue;
            }

            db.ItensVendaGelados.Add(MapeadorVenda.ParaLinha(venda.Id, item, relogio.Agora));
        }

        db.ItensVendaGelados.RemoveRange(gelados.Values);

        // Cobranças PIX (16.7): a nova entra depois do pagamento a que se liga (FK); a do pagamento removido muda o status.
        var cobrancas = await db.CobrancasPix.Where(c => c.VendaId == venda.Id).ToDictionaryAsync(c => c.Id, ct);
        foreach (var cobranca in venda.CobrancasPix)
        {
            if (!cobrancas.TryGetValue(cobranca.Id, out var linha))
            {
                linha = new CobrancaPixRegistro();
                db.CobrancasPix.Add(linha);
            }

            MapeadorVenda.CopiarCobranca(venda, cobranca, linha, relogio.Agora);
        }
    }

    private async Task GravarOrcamentoAsync(PdvDbContext db, Venda venda, CancellationToken ct)
    {
        var linha = await db.VendasOrcamento.FirstOrDefaultAsync(o => o.VendaId == venda.Id, ct);
        if (venda.Orcamento is { } orcamento)
        {
            if (linha is null)
            {
                db.VendasOrcamento.Add(MapeadorVenda.ParaLinha(venda.Id, orcamento, venda.DescontoOrcamento, relogio.Agora));
            }
            else
            {
                linha.DescontoOrcamento = venda.DescontoOrcamento;
            }
        }
        else if (linha is not null)
        {
            db.VendasOrcamento.Remove(linha);
        }

        var itens = await db.ItensVendaOrcamento.Where(i => i.VendaId == venda.Id).ToDictionaryAsync(i => i.ItemVendaId, ct);
        foreach (var item in venda.Itens.Where(i => i.Orcamento is not null))
        {
            if (itens.Remove(item.Id, out var existente))
            {
                existente.DescontoItemOrcamento = item.DescontoItemOrcamento;
                continue;
            }

            db.ItensVendaOrcamento.Add(MapeadorVenda.ParaLinhaOrcamento(venda.Id, item));
        }

        db.ItensVendaOrcamento.RemoveRange(itens.Values);
    }

    private static Task<VendaOrcamentoLocal?> OrcamentoAsync(PdvDbContext db, Guid vendaId, CancellationToken ct) =>
        db.VendasOrcamento.AsNoTracking().FirstOrDefaultAsync(o => o.VendaId == vendaId, ct);

    private static async Task<List<ItemVendaOrcamentoLocal>> ItensOrcamentoAsync(PdvDbContext db, Guid vendaId, CancellationToken ct) =>
        await db.ItensVendaOrcamento.AsNoTracking().Where(i => i.VendaId == vendaId).ToListAsync(ct);

    /// <summary>Linhas do espelho das formas dos pagamentos da venda (as regras sem coluna em <c>pagamentos_venda</c>).</summary>
    private static async Task<Dictionary<Guid, FormaPagamentoRegistro>> FormasAsync(PdvDbContext db, VendaRegistro venda, CancellationToken ct)
    {
        var ids = venda.Pagamentos.Select(p => p.FormaPagamentoId).Distinct().ToList();
        return ids.Count == 0
            ? []
            : await db.FormasPagamento.AsNoTracking().Where(f => ids.Contains(f.Id)).ToDictionaryAsync(f => f.Id, ct);
    }

    private static async Task<List<CobrancaPixRegistro>> CobrancasAsync(PdvDbContext db, Guid vendaId, CancellationToken ct) =>
        await db.CobrancasPix.AsNoTracking().Where(c => c.VendaId == vendaId).ToListAsync(ct);

    private static async Task<List<CascoDescontadoVendaLocal>> CascosDescontadosAsync(PdvDbContext db, Guid vendaId, CancellationToken ct) =>
        await db.CascosDescontadosVenda.AsNoTracking().Where(c => c.VendaId == vendaId).ToListAsync(ct);

    private static async Task<List<CascoEmprestadoVendaLocal>> CascosEmprestadosAsync(PdvDbContext db, Guid vendaId, CancellationToken ct) =>
        await db.CascosEmprestadosVenda.AsNoTracking().Where(c => c.VendaId == vendaId).ToListAsync(ct);

    private static async Task<List<ItemVendaGeladoLocal>> GeladosAsync(PdvDbContext db, Guid vendaId, CancellationToken ct) =>
        await db.ItensVendaGelados.AsNoTracking().Where(g => g.VendaId == vendaId).ToListAsync(ct);

    private static async Task<List<LiberacaoVendaLocal>> LiberacoesAsync(PdvDbContext db, Guid vendaId, CancellationToken ct) =>
        await db.LiberacoesVenda.AsNoTracking().Where(l => l.VendaId == vendaId).ToListAsync(ct);

    /// <summary>
    /// O total que o supervisor liberou acima do limite de valor (PDV 29.3; F3-B24): o maior <c>depois.total</c> das
    /// auditorias <c>limite_valor_liberado</c> da venda com o supervisor (<c>autorizado_por_id</c>), gravadas no mesmo
    /// commit da linha <c>limite_valor</c>. Só procura com a linha (a venda sem ela não lê a auditoria); sem a auditoria (a
    /// venda reidratada da nuvem) ou com o <c>depois</c> ilegível, nulo: o <c>F10</c> pede o supervisor de novo, e nunca
    /// a venda fica liberada até o total gravado agora (<see cref="Venda.LimiteValorLiberadoAte"/>).
    /// </summary>
    private static async Task<decimal?> LimiteValorLiberadoAteAsync(
        PdvDbContext db, Guid vendaId, List<LiberacaoVendaLocal> liberacoes, CancellationToken ct)
    {
        if (!liberacoes.Any(l => l.Acao == AcaoLiberacao.LimiteValor))
        {
            return null;
        }

        var depois = await db.LogAuditoriaLocal.AsNoTracking()
            .Where(a => a.Acao == Venda.AcaoAuditoriaLimiteValorLiberado && a.RegistroId == vendaId && a.AutorizadoPorId != null)
            .Select(a => a.Depois)
            .ToListAsync(ct);
        decimal? liberado = null;
        foreach (var json in depois)
        {
            if (TotalDoDepois(json) is { } total && total > (liberado ?? 0m))
            {
                liberado = total;
            }
        }

        return liberado;
    }

    private static decimal? TotalDoDepois(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return null;
        }

        try
        {
            return JsonNode.Parse(json)?["total"] is JsonValue valor
                   && valor.TryGetValue<string>(out var texto)
                   && decimal.TryParse(texto, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var total)
                ? total
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static Task<VendaRegistro?> CarregarAsync(PdvDbContext db, Guid id, bool rastrear, CancellationToken ct)
    {
        var consulta = db.Vendas.Include(v => v.Itens).ThenInclude(i => i.Complementos).Include(v => v.Pagamentos).AsSplitQuery();
        return (rastrear ? consulta : consulta.AsNoTracking()).FirstOrDefaultAsync(v => v.Id == id, ct);
    }

    private static async Task<EstadoOperacao> ObterEstadoOperacaoAsync(PdvDbContext db, CancellationToken ct)
    {
        var estado = await db.EstadoOperacao.FirstOrDefaultAsync(ct);
        if (estado is null)
        {
            estado = new EstadoOperacao();
            db.EstadoOperacao.Add(estado);
        }

        return estado;
    }

    internal async Task<long> ProximoValorAsync(PdvDbContext db, string chave, CancellationToken ct)
    {
        var sequencia = await db.SequenciasLocais.FirstOrDefaultAsync(s => s.Chave == chave, ct);
        if (sequencia is null)
        {
            sequencia = new SequenciaLocal { Chave = chave, UltimoValor = 0 };
            db.SequenciasLocais.Add(sequencia);
        }

        sequencia.UltimoValor++;
        sequencia.AtualizadoEm = relogio.Agora;
        return sequencia.UltimoValor;
    }
}

/// <summary>
/// O limite <c>pdv.limite_venda_em_aberto</c> atingido (PDV 29.3; F3-B23): a tela troca a mensagem pela que tem a tecla de
/// <c>recuperar_venda</c> do mapa da loja (<see cref="RepositorioVendas.MensagemLimiteSuspensas"/>).
/// </summary>
public sealed class LimiteSuspensasException(int limite) : RegraNegocioException(RepositorioVendas.MensagemLimiteSuspensas(limite))
{
    public int Limite { get; } = limite;
}
