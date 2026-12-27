using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Repositorios;

/// <summary>
/// O vale-troca que a troca emite (PDV 23.2; F3-B47): o código sai de <c>sequencias_locais['vale']</c> dentro do commit da
/// troca, e o resumo dos 4 dígitos (<see cref="ConferenciaVale.Resumir"/>) é calculado ali, sobre o código final. Os
/// dígitos ficam só com quem chama (para a impressão); nunca são gravados.
/// </summary>
/// <param name="Conferencia">Os 4 dígitos (<see cref="ConferenciaVale.Gerar"/>); nulo com <c>pdv.vale_exige_conferencia</c> desligada.</param>
/// <param name="LojaCodigo">O código da loja do terminal (o da ativação, que a sessão guarda): o <c>LL</c> do <c>VC…</c>.</param>
public sealed record ValeTrocaNovo(DateOnly Validade, Guid? PessoaId, string? Conferencia, int LojaCodigo);

/// <summary>A troca daqui que emitiu o vale e que a nuvem ainda não tem.</summary>
/// <param name="ACaminho">O <c>troca.registrada</c> ainda vai subir (pendente, enviando ou erro temporário); falso = recusado.</param>
public sealed record TrocaDoValeNaoRefletida(Guid TrocaId, bool ACaminho);

/// <summary>A troca como ficou gravada: as linhas que o evento leva (o vale e a emissão, ou a saída da gaveta).</summary>
public sealed record TrocaGravada(
    TrocaRegistro Troca,
    IReadOnlyList<ItemTrocaRegistro> Itens,
    ValeRegistro? Vale,
    MovimentoValeRegistro? Emissao,
    MovimentoCaixaRegistro? Movimento,
    long Sequencia);

public sealed partial class RepositorioCaixa
{
    public const string MensagemTrocaAcimaDoDevolvivel = "Item já devolvido: a quantidade passa do que ainda pode voltar.";
    public const string MensagemVendaComTroca = "Esta venda já teve troca: cancele a troca primeiro (pelo ERP).";

    /// <summary>
    /// A venda nova da troca imediata que usou o crédito inteiro: o vale nunca saiu impresso (os 4 dígitos ficaram só na
    /// memória), e o cancelamento no caixa devolveria o valor a um vale que ninguém consegue usar.
    /// </summary>
    public const string MensagemVendaComCreditoSemVale =
        "Esta venda usou o crédito de uma troca cujo vale não saiu impresso: cancele pelo ERP (lá o vale é cancelado e outro é emitido ao cliente).";

    /// <summary>
    /// Grava a troca (PDV 23; F3-B47) num commit só: <c>trocas</c>, <c>itens_troca</c>, o vale local (<c>criado_localmente</c>,
    /// saldo 0 e versão 0, MD 4.5) com a emissão em <c>movimentos_vale</c> ligada ao evento, ou a saída
    /// <c>devolucao_troca</c> da gaveta; o <c>troca.registrada</c> (montado por <paramref name="evento"/> com o id que recebe)
    /// e a auditoria. Confere de novo, dentro da transação, a sessão aberta e o devolvível pelas trocas já gravadas aqui (a
    /// tela já conferiu, mas duas trocas da mesma venda podem se cruzar).
    /// </summary>
    public async Task<TrocaGravada> RegistrarTrocaAsync(
        TrocaRegistro troca,
        IReadOnlyList<ItemTrocaRegistro> itens,
        ValeTrocaNovo? vale,
        Func<TrocaGravada, Guid, EventoParaOutbox> evento,
        IReadOnlyList<RegistroAuditoria>? auditoria = null,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(troca);
        ArgumentNullException.ThrowIfNull(itens);
        ArgumentNullException.ThrowIfNull(evento);
        if (ResolucaoTroca.EmiteVale(troca.Resolucao) != (vale is not null))
        {
            throw new InvalidOperationException("O vale-troca vai só na troca imediata e no vale-troca.");
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var sessao = await ExigirSessaoAsync(db, troca.SessaoCaixaId ?? Guid.Empty, ct);
        if (troca.VendaOrigemId is { } vendaId)
        {
            await ConferirDevolvivelAsync(db, vendaId, itens, ct);
        }

        var agora = relogio.Agora;
        Carimbar(troca);
        db.Trocas.Add(troca);
        foreach (var i in itens)
        {
            i.TrocaId = troca.Id;
            Carimbar(i);
            db.ItensTroca.Add(i);
        }

        var eventoId = IdGerador.Novo();
        ValeRegistro? valeRegistro = null;
        MovimentoValeRegistro? emissao = null;
        MovimentoCaixaRegistro? movimento = null;
        if (vale is not null)
        {
            var codigo = CodigoVale.MontarVale(vale.LojaCodigo, troca.NumeroCaixa, await ProximoValeAsync(db, ct));
            valeRegistro = new ValeRegistro
            {
                Id = IdGerador.Novo(),
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 0,
                CriadoLocalmente = true,
                Codigo = codigo,
                Tipo = "vale_troca",
                PessoaId = vale.PessoaId,
                LojaEmissaoId = troca.LojaId,
                TerminalEmissaoId = troca.TerminalId,
                ValorOriginal = troca.ValorTotal,
                Saldo = 0m,
                Validade = vale.Validade,
                Status = StatusVale.Ativo,
                OrigemTipo = "troca",
                OrigemId = troca.Id,
                ConferenciaHash = vale.Conferencia is { } digitos ? ConferenciaVale.Resumir(codigo, digitos) : null,
                EmitidoEm = troca.OcorridaEm,
                EmitidoPorId = troca.OperadorId,
            };
            db.Set<ValeRegistro>().Add(valeRegistro);
            emissao = new MovimentoValeRegistro
            {
                Id = IdGerador.Novo(),
                CriadoEm = agora,
                AtualizadoEm = agora,
                ValeId = valeRegistro.Id,
                Tipo = TipoMovimentoVale.Emissao,
                Valor = troca.ValorTotal,
                TrocaId = troca.Id,
                TerminalId = troca.TerminalId,
                UsuarioId = troca.OperadorId,
                OcorridoEm = troca.OcorridaEm,
                EventoId = eventoId,
            };
            db.MovimentosVale.Add(emissao);
            troca.ValeId = valeRegistro.Id;
        }
        else if (troca.Resolucao == ResolucaoTroca.Dinheiro)
        {
            movimento = new MovimentoCaixaRegistro
            {
                Id = IdGerador.Novo(),
                SessaoCaixaId = sessao.Id,
                LojaId = sessao.LojaId,
                CaixaId = sessao.CaixaId,
                NumeroCaixa = sessao.NumeroCaixa,
                TerminalId = sessao.TerminalId,
                Tipo = TipoMovimentoCaixa.DevolucaoTroca,
                Valor = troca.ValorTotal,
                OperadorId = troca.OperadorId,
                OcorridoEm = troca.OcorridaEm,
                AutorizadoPorId = troca.AutorizadoPorId,
                TrocaId = troca.Id,
                Observacao = "Devolução em dinheiro da troca",
            };
            Carimbar(movimento);
            db.MovimentosCaixa.Add(movimento);
            troca.MovimentoCaixaId = movimento.Id;
        }

        var parcial = new TrocaGravada(troca, itens, valeRegistro, emissao, movimento, 0);
        var paraOutbox = evento(parcial, eventoId);
        if (paraOutbox.Id != eventoId)
        {
            throw new InvalidOperationException("O troca.registrada tem de usar o id que liga a emissão do vale ao evento.");
        }

        var gravado = await _gravador.GravarAsync(db, paraOutbox, ct);
        AdicionarAuditoria(db, auditoria, sessao.Id);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return parcial with { Sequencia = gravado.Sequencia };
    }

    /// <summary>O próximo número de <c>sequencias_locais['vale']</c> (a ativação o semeia com o último da nuvem).</summary>
    private async Task<int> ProximoValeAsync(PdvDbContext db, CancellationToken ct)
    {
        var sequencia = await db.SequenciasLocais.FirstOrDefaultAsync(s => s.Chave == SequenciaLocal.Vale, ct);
        if (sequencia is null)
        {
            sequencia = new SequenciaLocal { Chave = SequenciaLocal.Vale };
            db.SequenciasLocais.Add(sequencia);
        }

        sequencia.UltimoValor++;
        sequencia.AtualizadoEm = relogio.Agora;
        if (sequencia.UltimoValor > CodigoVale.ValeNumeroMaximo)
        {
            throw new RegraNegocioException("A numeração de vales deste caixa acabou: fale com o suporte.");
        }

        return (int)sequencia.UltimoValor;
    }

    /// <summary>A troca não passa do vendido − o já devolvido nas trocas gravadas aqui (as linhas da venda deste caixa).</summary>
    private static async Task ConferirDevolvivelAsync(PdvDbContext db, Guid vendaId, IReadOnlyList<ItemTrocaRegistro> itens, CancellationToken ct)
    {
        var vendidos = await db.ItensVenda.AsNoTracking().Where(i => i.VendaId == vendaId && !i.Cancelado)
            .ToDictionaryAsync(i => i.Id, i => i.Quantidade, ct);
        if (vendidos.Count == 0)
        {
            return;
        }

        var devolvidos = await DevolvidoAsync(db, vendaId, ct);
        foreach (var i in itens.Where(i => i.ItemVendaOrigemId is not null))
        {
            var origem = i.ItemVendaOrigemId!.Value;
            if (vendidos.TryGetValue(origem, out var vendido) && devolvidos.GetValueOrDefault(origem) + i.Quantidade > vendido)
            {
                throw new RegraNegocioException(MensagemTrocaAcimaDoDevolvivel);
            }
        }
    }

    private static async Task<Dictionary<Guid, decimal>> DevolvidoAsync(PdvDbContext db, Guid vendaId, CancellationToken ct)
    {
        var linhas = await (
                from i in db.ItensTroca.AsNoTracking()
                join t in db.Trocas.AsNoTracking() on i.TrocaId equals t.Id
                where t.VendaOrigemId == vendaId && t.Status == "registrada" && i.ItemVendaOrigemId != null
                select new { Item = i.ItemVendaOrigemId!.Value, i.Quantidade })
            .ToListAsync(ct);
        return linhas.GroupBy(l => l.Item).ToDictionary(g => g.Key, g => g.Sum(l => l.Quantidade));
    }

    /// <summary>O já devolvido de cada item da venda em todas as trocas registradas neste caixa (a conta sem a nuvem).</summary>
    public async Task<IReadOnlyDictionary<Guid, decimal>> DevolvidoNoCaixaAsync(Guid vendaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await DevolvidoAsync(db, vendaId, ct);
    }

    /// <summary>
    /// O já devolvido de cada item da venda nas trocas registradas aqui que a nuvem <b>ainda não tem</b>: o
    /// <c>troca.registrada</c> a subir (pendente, enviando, erro temporário) ou recusado e não descartado no ERP. Somado ao
    /// devolvido que a nuvem responde, dá o total (a troca já confirmada está na conta da nuvem; somar todas contaria em dobro).
    /// </summary>
    public async Task<IReadOnlyDictionary<Guid, decimal>> DevolvidoNaoEnviadoAsync(Guid vendaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linhas = await (
                from i in db.ItensTroca.AsNoTracking()
                join t in db.Trocas.AsNoTracking() on i.TrocaId equals t.Id
                join e in db.EventosSaida.AsNoTracking() on t.Id equals e.AgregadoId
                where t.VendaOrigemId == vendaId && t.Status == "registrada" && i.ItemVendaOrigemId != null && e.Tipo == TipoEventoTroca
                select new { Item = i.ItemVendaOrigemId!.Value, i.Quantidade, e.Status, e.Resultado })
            .ToListAsync(ct);
        return linhas.Where(l => NaoRefletido(l.Status, l.Resultado))
            .GroupBy(l => l.Item)
            .ToDictionary(g => g.Key, g => g.Sum(l => l.Quantidade));
    }

    /// <summary>
    /// As trocas daqui que emitiram estes vales e que a nuvem ainda não tem (o <c>troca.registrada</c> a subir, ou recusado e
    /// não descartado), por vale: a venda paga com eles declara a troca como dependência (SYNC 8.5), e o 404 da consulta
    /// online só passa ao espelho com a troca <see cref="TrocaDoValeNaoRefletida.ACaminho"/>.
    /// </summary>
    public async Task<IReadOnlyDictionary<Guid, TrocaDoValeNaoRefletida>> TrocasNaoRefletidasDosValesAsync(
        IReadOnlyCollection<Guid> valeIds, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(valeIds);
        if (valeIds.Count == 0)
        {
            return new Dictionary<Guid, TrocaDoValeNaoRefletida>();
        }

        var ids = valeIds.Distinct().ToList();
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linhas = await (
                from t in db.Trocas.AsNoTracking()
                join e in db.EventosSaida.AsNoTracking() on t.Id equals e.AgregadoId
                where t.ValeId != null && ids.Contains(t.ValeId.Value) && e.Tipo == TipoEventoTroca
                select new { Vale = t.ValeId!.Value, Troca = t.Id, e.Status, e.Resultado })
            .ToListAsync(ct);
        return linhas.Where(l => NaoRefletido(l.Status, l.Resultado))
            .GroupBy(l => l.Vale)
            .ToDictionary(g => g.Key, g => new TrocaDoValeNaoRefletida(g.First().Troca, ACaminho(g.First().Status)));
    }

    /// <summary>O tipo do evento da troca no outbox (o <c>FabricaEventosTroca</c> do Sync).</summary>
    public const string TipoEventoTroca = "troca.registrada";

    private static bool ACaminho(string status) =>
        status is StatusEventoSaida.Pendente or StatusEventoSaida.Enviando or StatusEventoSaida.ErroTemporario;

    private static bool NaoRefletido(string status, string? resultado) =>
        ACaminho(status) || (status == StatusEventoSaida.Rejeitado && !ConsultasVendaLocal.Descartado(resultado));

    /// <summary>
    /// A venda paga com o vale de uma troca deste caixa que nunca entrou na fila de impressão (a troca imediata cujo crédito a
    /// venda nova usou inteiro): ela não se cancela no caixa (<see cref="MensagemVendaComCreditoSemVale"/>).
    /// </summary>
    public async Task<bool> VendaComCreditoSemValeAsync(Guid vendaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await VendaComCreditoSemValeAsync(db, vendaId, ct);
    }

    private static Task<bool> VendaComCreditoSemValeAsync(PdvDbContext db, Guid vendaId, CancellationToken ct) =>
        (from p in db.PagamentosVenda.AsNoTracking()
         join t in db.Trocas.AsNoTracking() on p.ValeId equals t.ValeId
         where p.VendaId == vendaId && p.ValeId != null && p.Status == StatusPagamento.Aprovado
               && !db.FilaImpressao.Any(f => f.TipoDocumento == TipoDocumentoVale && f.ReferenciaId == p.ValeId)
         select p.Id).AnyAsync(ct);

    /// <summary>
    /// O código do vale quando ele é o de uma troca deste caixa que nunca entrou na fila de impressão (o crédito da troca
    /// imediata cujo papel não saiu: os dígitos ficaram só na memória); nulo para qualquer outro vale. O pagamento em vale
    /// removido de uma venda aberta ou suspensa avisa o operador (revisão D63 do PR-26).
    /// </summary>
    public async Task<string?> CodigoValeTrocaSemPapelAsync(Guid valeId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        if (!await db.Trocas.AsNoTracking().AnyAsync(t => t.ValeId == valeId, ct)
            || await db.FilaImpressao.AsNoTracking().AnyAsync(f => f.TipoDocumento == TipoDocumentoVale && f.ReferenciaId == valeId, ct))
        {
            return null;
        }

        return await db.Set<ValeRegistro>().AsNoTracking().Where(v => v.Id == valeId).Select(v => v.Codigo).FirstOrDefaultAsync(ct);
    }

    /// <summary>
    /// As vendas pagas deste caixa com o CPF/CNPJ (sem máscara) na nota ou com o cliente desse documento, das mais novas às
    /// mais velhas (até <paramref name="maximo"/>): a troca pelo documento acha a venda daqui sem a nuvem (PDV 23.1). A fora
    /// do prazo também aparece (a tela pede <c>pdv.troca.fora_prazo</c>, como na nuvem).
    /// </summary>
    public async Task<IReadOnlyList<Guid>> VendasPorDocumentoAsync(string documento, int maximo, CancellationToken ct = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(documento);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var clientes = await db.Pessoas.AsNoTracking().Where(p => p.CpfCnpj == documento).Select(p => p.Id)
            .Concat(db.PessoasLocais.AsNoTracking().Where(l => l.CpfCnpj == documento).Select(l => l.Id))
            .ToListAsync(ct);
        var linhas = await db.Vendas.AsNoTracking()
            .Where(v => v.ExcluidoEm == null && v.FinalizadaEm != null
                        && (v.Status == StatusVenda.Finalizada || v.Status == StatusVenda.Cancelada)
                        && (v.CpfCnpjNota == documento || (v.ClienteId != null && clientes.Contains(v.ClienteId.Value))))
            .Select(v => new { v.Id, v.FinalizadaEm })
            .ToListAsync(ct);
        // A ordem fica em memória (o SQLite do EF não ordena o DateTimeOffset gravado como texto com o fuso).
        return [.. linhas.OrderByDescending(v => v.FinalizadaEm).Take(maximo).Select(v => v.Id)];
    }

    /// <summary>A venda tem troca registrada neste caixa (D228: não se cancela mais no caixa).</summary>
    public async Task<bool> VendaComTrocaAsync(Guid vendaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await VendaComTrocaAsync(db, vendaId, ct);
    }

    private static Task<bool> VendaComTrocaAsync(PdvDbContext db, Guid vendaId, CancellationToken ct) =>
        db.Trocas.AsNoTracking().AnyAsync(t => t.VendaOrigemId == vendaId && t.Status == "registrada", ct);

    /// <summary>
    /// Apaga o conteúdo dos trabalhos <c>vale</c> e <c>vale_2via</c> da fila (D226): os que já saíram (e o original substituído
    /// pela 2ª via, cancelado), quando a sessão fecha; os que não saíram, depois de 7 dias. Os 4 dígitos só existem nesse conteúdo: depois disso, a 2ª via não sai mais (vale perdido:
    /// cancela e emite outro). Devolve quantos trabalhos foram limpos.
    /// </summary>
    public async Task<int> LimparConteudoValesAsync(bool fechamento, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var limite = relogio.Agora.AddDays(-DiasConteudoVale);
        var trabalhos = await db.FilaImpressao
            .Where(f => f.TipoDocumento == TipoDocumentoVale || f.TipoDocumento == TipoDocumentoValeSegundaVia)
            .ToListAsync(ct);
        var limpos = 0;
        // O tamanho do conteúdo fica no filtro em memória (o SQLite do EF não traduz o Length do blob).
        foreach (var f in trabalhos.Where(f => f.Conteudo.Length > 0 && ((fechamento && f.Status is "impresso" or "cancelado") || f.CriadoEm <= limite)))
        {
            f.Conteudo = [];
            if (f.Status is "pendente" or "falhou")
            {
                f.Status = "cancelado";
                f.UltimoErro = "conteúdo do vale apagado (prazo de 7 dias)";
            }

            limpos++;
        }

        await db.SaveChangesAsync(ct);
        return limpos;
    }

    /// <summary>
    /// A venda deste caixa para a troca (PDV 23.2): as linhas com o líquido pago, o já devolvido nas trocas daqui, o casco
    /// cobrado (D219) e o "só valor" pelo espelho do produto (D93). O dia que conta para o prazo é o operacional da venda (ou
    /// o da finalização no <paramref name="fuso"/>). Nula se o caixa não tem a venda paga.
    /// </summary>
    public async Task<VendaOrigemTroca?> VendaParaTrocaAsync(Guid vendaId, TimeZoneInfo fuso, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(fuso);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var venda = await db.Vendas.AsNoTracking()
            .Where(v => v.Id == vendaId && v.ExcluidoEm == null && v.FinalizadaEm != null
                        && (v.Status == StatusVenda.Finalizada || v.Status == StatusVenda.Cancelada))
            .Select(v => new { v.Id, v.Numero, v.NumeroCaixa, v.DiaOperacional, v.FinalizadaEm, v.ClienteId, v.Status })
            .FirstOrDefaultAsync(ct);
        if (venda is null)
        {
            return null;
        }

        var itens = await db.ItensVenda.AsNoTracking().Where(i => i.VendaId == vendaId && i.ExcluidoEm == null).OrderBy(i => i.Sequencia).ToListAsync(ct);
        var devolvidos = await DevolvidoAsync(db, vendaId, ct);
        var produtos = itens.Select(i => i.ProdutoId).Distinct().ToList();
        var soValor = await db.Produtos.AsNoTracking()
            .Where(p => produtos.Contains(p.Id))
            .Select(p => new { p.Id, p.Tipo, p.ControlaEstoque })
            .ToDictionaryAsync(p => p.Id, p => !p.ControlaEstoque || p.Tipo == TipoProduto.Kit || p.Tipo == TipoProduto.Produzido || p.Tipo == TipoProduto.Servico, ct);
        var dia = venda.DiaOperacional ?? DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(venda.FinalizadaEm!.Value, fuso).DateTime);
        // A baixa interna (F3-B52): paga só com a forma consumo_interno (os aprovados, ou os estornados da cancelada).
        var formasPagas = await db.PagamentosVenda.AsNoTracking()
            .Where(p => p.VendaId == vendaId && (p.Status == StatusPagamento.Aprovado || p.Status == StatusPagamento.Estornado))
            .Select(p => p.TipoForma)
            .ToListAsync(ct);
        var baixaInterna = formasPagas.Count > 0 && formasPagas.All(t => t == RegrasFormaPagamento.TipoBaixaInterna);
        return new VendaOrigemTroca(
            venda.Id, venda.Numero, venda.NumeroCaixa, dia, venda.ClienteId, venda.Status == StatusVenda.Cancelada, DoCaixa: true,
            itens.Select(i => new ItemOrigemTroca(
                i.Id, i.Sequencia, i.ProdutoId, i.VariacaoId, i.LoteId, i.Descricao, i.Quantidade, i.ValorLiquido,
                devolvidos.GetValueOrDefault(i.Id), i.Cancelado, i.KitGrupoId, i.VasilhameItemOrigemId is not null,
                soValor.GetValueOrDefault(i.ProdutoId))).ToList(),
            baixaInterna);
    }

    /// <summary>
    /// A venda paga deste caixa pelo número (o cupom de troca e o número digitado; o número só é único por loja e caixa):
    /// a finalizada ou a cancelada (a tela recusa a cancelada). Nula se o caixa não a tem.
    /// </summary>
    public async Task<Guid?> VendaPorNumeroAsync(long numero, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.Vendas.AsNoTracking()
            .Where(v => v.Numero == numero && v.ExcluidoEm == null && v.FinalizadaEm != null
                        && (v.Status == StatusVenda.Finalizada || v.Status == StatusVenda.Cancelada))
            .Select(v => (Guid?)v.Id)
            .FirstOrDefaultAsync(ct);
    }

    /// <summary>
    /// Os produtos da troca no espelho: se devolvem só o valor (kit, produzido, serviço ou sem controle de estoque; D93,
    /// D218) e o preço de venda atual (o teto da troca sem a venda de origem, D92). O que não está no espelho fica de fora.
    /// </summary>
    public async Task<IReadOnlyDictionary<Guid, (bool SoValor, decimal PrecoAtual, string Descricao)>> ProdutosDaTrocaAsync(
        IReadOnlyCollection<Guid> produtos, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(produtos);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var ids = produtos.Distinct().ToList();
        var linhas = await db.Produtos.AsNoTracking()
            .Where(p => ids.Contains(p.Id))
            .Select(p => new { p.Id, p.Tipo, p.ControlaEstoque, p.PrecoVenda, Descricao = p.Nome })
            .ToListAsync(ct);
        return linhas.ToDictionary(
            p => p.Id,
            p => (!p.ControlaEstoque || p.Tipo is TipoProduto.Kit or TipoProduto.Produzido or TipoProduto.Servico, p.PrecoVenda, p.Descricao));
    }

    /// <summary>
    /// O conteúdo original do vale na fila (a 2ª via sai dele, com os mesmos dígitos; D226): nulo sem o trabalho, vazio
    /// depois de apagado (a sessão fechou ou passaram 7 dias).
    /// </summary>
    public async Task<byte[]?> OriginalValeAsync(Guid valeId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.FilaImpressao.AsNoTracking()
            .Where(f => f.TipoDocumento == TipoDocumentoVale && f.ReferenciaId == valeId)
            .OrderBy(f => f.CriadoEm)
            .Select(f => f.Conteudo)
            .FirstOrDefaultAsync(ct);
    }

    /// <summary>
    /// Se o vale já saiu impresso (o original ou uma 2ª via): a 2ª via é só do vale que não saiu (D226); o vale impresso e
    /// perdido se cancela e se emite outro com o saldo.
    /// </summary>
    public async Task<bool> ValeJaImpressoAsync(Guid valeId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.FilaImpressao.AsNoTracking()
            .AnyAsync(f => (f.TipoDocumento == TipoDocumentoVale || f.TipoDocumento == TipoDocumentoValeSegundaVia)
                           && f.ReferenciaId == valeId && f.Status == "impresso", ct);
    }

    /// <summary>
    /// A 2ª via substitui o original que não saiu: o trabalho <c>pendente</c> ou <c>falhou</c> do vale vira
    /// <c>cancelado</c>, para o F7 não imprimir o mesmo vale duas vezes (o conteúdo fica até o fechamento, de onde a
    /// próxima 2ª via ainda o lê, se esta também não sair).
    /// </summary>
    public async Task<int> SubstituirValeNaFilaAsync(Guid valeId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var trabalhos = await db.FilaImpressao
            .Where(f => f.TipoDocumento == TipoDocumentoVale && f.ReferenciaId == valeId && (f.Status == "pendente" || f.Status == "falhou"))
            .ToListAsync(ct);
        foreach (var f in trabalhos)
        {
            f.Status = "cancelado";
            f.UltimoErro = "substituído pela 2ª via";
        }

        await db.SaveChangesAsync(ct);
        return trabalhos.Count;
    }

    /// <summary>O tipo do trabalho do vale na <c>fila_impressao</c> (o mesmo do <c>LayoutVale</c> do Hardware).</summary>
    public const string TipoDocumentoVale = "vale";

    /// <summary>A 2ª via do vale na fila (os mesmos dígitos: o conteúdo também é apagado).</summary>
    public const string TipoDocumentoValeSegundaVia = "vale_2via";

    /// <summary>Até quando o conteúdo do vale que não saiu fica na fila (D226).</summary>
    public const int DiasConteudoVale = 7;
}
