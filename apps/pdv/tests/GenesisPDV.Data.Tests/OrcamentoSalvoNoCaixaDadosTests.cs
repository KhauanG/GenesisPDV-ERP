using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// "Salvar como orçamento" no banco local (PDV 24.2; F3-B73; README › decisão 144): num commit só, a linha do orçamento
/// (versão 0, criada localmente, o número pendente 0), os itens, o <c>orcamento.criado_no_caixa</c> no outbox, a auditoria e
/// o encerramento da venda sem venda (o <c>excluido_em</c>, a <c>vendas_orcamento_locais</c>, nenhum evento de venda); ou
/// nada. A venda encerrada não volta à tela nem depois do reinício, e fica fora do resumo diário, do F12, do fechamento e da
/// subida; o número chega pelo resultado do próprio evento confirmado (também com outros eventos na frente da fila), e o
/// evento com erro, recusado ou descartado deixa a linha pendente, sem outro orçamento.
/// </summary>
public class OrcamentoSalvoNoCaixaDadosTests
{
    private static readonly ContextoVenda Contexto = new(Guid.CreateVersion7(), Guid.CreateVersion7(), 1, Guid.CreateVersion7(), 2, null);
    private static readonly Guid Operador = Guid.CreateVersion7();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<(BancoTemporario Banco, RepositorioVendas Repo, Venda Venda)> VendaAbertaAsync(
        ContextoVenda? contexto = null, BancoTemporario? existente = null)
    {
        var banco = existente ?? new BancoTemporario();
        if (existente is null)
        {
            await banco.InicializarAsync();
        }

        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var agora = banco.Relogio.Agora;
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(Ct), contexto ?? Contexto, Operador, agora);
        venda.AdicionarItem(new ProdutoResolvido(new ProdutoVenda(Guid.CreateVersion7(), 1, null, "ÁGUA CRYSTAL 500ML", "UN", 2.50m)), 4m, "1", agora);
        await repo.SalvarEmAndamentoAsync(venda, ct: Ct);
        return (banco, repo, venda);
    }

    private static (NovoOrcamento Orcamento, EventoParaOutbox Evento, RegistroAuditoria Auditoria) Orcamento(Venda venda, DateTimeOffset agora, Guid? id = null)
    {
        var conteudo = OrcamentoDaVenda.Montar(venda);
        var orcamento = new NovoOrcamento(
            id ?? Guid.CreateVersion7(), Contexto.LojaId, null, "CLIENTE DE TESTE", null, null, DateOnly.FromDateTime(agora.UtcDateTime), 15, null, null, 0m,
            null, conteudo.SubtotalBruto, conteudo.Total, null, null, Contexto.TerminalId, conteudo.Itens);
        var evento = new EventoParaOutbox(Guid.CreateVersion7(), "orcamento.criado_no_caixa", 1, "orcamento", orcamento.Id, agora, "{}", new string('0', 64))
        {
            UsuarioId = Operador,
        };
        return (orcamento, evento, new RegistroAuditoria("criar", Operador, "orcamentos", orcamento.Id, "Venda salva como orçamento"));
    }

    [Fact]
    public async Task Orcamento_evento_auditoria_e_encerramento_vao_no_mesmo_commit()
    {
        var (banco, repo, venda) = await VendaAbertaAsync();
        using var _ = banco;
        var (orcamento, evento, auditoria) = Orcamento(venda, banco.Relogio.Agora);

        await repo.EncerrarComoOrcamentoAsync(venda, orcamento, evento, auditoria, Ct);

        await using var db = banco.Fabrica.CreateDbContext();
        var linha = await db.Set<OrcamentoRegistro>().AsNoTracking().SingleAsync(Ct);
        Assert.Equal((orcamento.Id, ConsultasVendaLocal.CodigoOrcamentoPendente, 0L, true), (linha.Id, linha.Codigo, linha.Versao, linha.CriadoLocalmente));
        Assert.Equal(("aberto", "pdv", true, 10m, (Guid?)Operador), (linha.Status, linha.Origem, linha.Ativo, linha.Total, linha.CriadoPorId));
        Assert.Equal(orcamento.ValidoAte, (await db.Set<OrcamentoRegistro>().AsNoTracking().SingleAsync(Ct)).ValidoAte);
        var item = await db.Set<ItemOrcamentoRegistro>().AsNoTracking().SingleAsync(Ct);
        Assert.Equal((4m, 2.50m, 10m, true), (item.Quantidade, item.PrecoUnitario, item.ValorTotal, item.CriadoLocalmente));
        Assert.Equal(["orcamento.criado_no_caixa"], await db.EventosSaida.AsNoTracking().Select(e => e.Tipo).ToListAsync(Ct));
        // A venda: o status fica (nenhum venda.cancelada), o excluido_em a tira de tudo e a linha diz em que orçamento virou.
        var linhaVenda = await db.Vendas.AsNoTracking().SingleAsync(Ct);
        Assert.Equal(StatusVenda.EmAndamento, linhaVenda.Status);
        Assert.NotNull(linhaVenda.ExcluidoEm);
        Assert.Equal(orcamento.Id.ToString("D"), banco.Escalar("select orcamento_id from vendas_orcamento_locais"));
        Assert.Equal(1L, banco.Escalar("select count(*) from log_auditoria_local where acao = 'criar' and entidade = 'orcamentos'"));
        // A tela não a recupera, nem no reinício (outro repositório sobre o mesmo banco).
        Assert.Null(await repo.ObterVendaAtualAsync(Ct));
        Assert.Null(await new RepositorioVendas(banco.Fabrica, banco.Relogio).ObterVendaAtualAsync(Ct));
        Assert.Null(await new ConsultasVendaLocal(banco.Fabrica).VendaAbertaComOrcamentoAsync(orcamento.Id, null, Ct));
    }

    [Fact]
    public async Task Falha_no_meio_nao_grava_nada()
    {
        var (banco, repo, venda) = await VendaAbertaAsync();
        using var _ = banco;
        var agora = banco.Relogio.Agora;
        var id = Guid.CreateVersion7();
        // Um orçamento com o mesmo id já no espelho: a linha nova bate na chave e o commit inteiro volta.
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            db.Set<OrcamentoRegistro>().Add(new OrcamentoRegistro
            {
                Id = id,
                Codigo = 7,
                LojaId = Contexto.LojaId,
                Nome = "OUTRO",
                Data = DateOnly.FromDateTime(agora.UtcDateTime),
                DiasValidade = 7,
                ValidoAte = DateOnly.FromDateTime(agora.UtcDateTime).AddDays(7),
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 3,
            });
            await db.SaveChangesAsync(Ct);
        }

        var (orcamento, evento, auditoria) = Orcamento(venda, agora, id);
        await Assert.ThrowsAnyAsync<Exception>(() => repo.EncerrarComoOrcamentoAsync(venda, orcamento, evento, auditoria, Ct));

        Assert.Equal(0L, banco.Escalar("select count(*) from eventos_saida"));
        Assert.Equal(0L, banco.Escalar("select count(*) from itens_orcamento"));
        Assert.Equal(0L, banco.Escalar("select count(*) from vendas_orcamento_locais"));
        Assert.Equal(0L, banco.Escalar("select count(*) from log_auditoria_local where entidade = 'orcamentos'"));
        Assert.True(banco.Escalar("select excluido_em from vendas") is null or DBNull);
        Assert.NotNull(await repo.ObterVendaAtualAsync(Ct));
    }

    [Fact]
    public async Task Venda_fora_do_andamento_e_recusada_sem_gravar()
    {
        var (banco, repo, venda) = await VendaAbertaAsync();
        using var _ = banco;
        var (orcamento, evento, auditoria) = Orcamento(venda, banco.Relogio.Agora);
        venda.IniciarPagamento();

        await Assert.ThrowsAsync<InvalidOperationException>(() => repo.EncerrarComoOrcamentoAsync(venda, orcamento, evento, auditoria, Ct));
        Assert.Equal(0L, banco.Escalar("select count(*) from orcamentos"));
    }

    [Fact]
    public async Task O_numero_chega_pelo_resultado_do_evento_confirmado()
    {
        var (banco, repo, venda) = await VendaAbertaAsync();
        using var _ = banco;
        var (orcamento, evento, auditoria) = Orcamento(venda, banco.Relogio.Agora);
        await repo.EncerrarComoOrcamentoAsync(venda, orcamento, evento, auditoria, Ct);
        var consultas = new ConsultasVendaLocal(banco.Fabrica);

        // Pendente: o evento não subiu.
        Assert.Null(await consultas.NumeroDoOrcamentoCriadoAsync(orcamento.Id, Ct));
        var abertos = await consultas.OrcamentosAbertosAsync(Contexto.LojaId, Ct);
        Assert.Equal(ConsultasVendaLocal.CodigoOrcamentoPendente, Assert.Single(abertos).Codigo);

        // Confirmado com o código: fica na linha local e na da venda encerrada.
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var e = await db.EventosSaida.SingleAsync(Ct);
            e.Status = StatusEventoSaida.Confirmado;
            e.Resultado = $$"""{"orcamento_id":"{{orcamento.Id}}","codigo":321}""";
            await db.SaveChangesAsync(Ct);
        }

        Assert.Equal(321, await consultas.NumeroDoOrcamentoCriadoAsync(orcamento.Id, Ct));
        Assert.Equal(321L, banco.Escalar("select codigo from orcamentos"));
        Assert.Equal("ORC00321", banco.Escalar("select codigo from vendas_orcamento_locais"));
        Assert.Equal(321, await consultas.NumeroDoOrcamentoCriadoAsync(orcamento.Id, Ct));
    }

    private static async Task MarcarEventoAsync(BancoTemporario banco, Guid orcamentoId, string status, string? resultado = null)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        var e = await db.EventosSaida.SingleAsync(x => x.AgregadoId == orcamentoId && x.Tipo == "orcamento.criado_no_caixa", Ct);
        e.Status = status;
        e.Resultado = resultado;
        e.UltimoErro = status == StatusEventoSaida.Rejeitado ? "VENDEDOR_INVALIDO: vendedor inativo" : null;
        await db.SaveChangesAsync(Ct);
    }

    [Theory]
    [InlineData(StatusEventoSaida.ErroTemporario, null, null)]
    [InlineData(StatusEventoSaida.Rejeitado, null, false)]
    [InlineData(StatusEventoSaida.Rejeitado, """{"descartado":true}""", true)]
    public async Task O_evento_recusado_ou_com_erro_nao_da_numero_e_a_linha_fica_pendente(string status, string? resultado, bool? descartado)
    {
        var (banco, repo, venda) = await VendaAbertaAsync();
        using var _ = banco;
        var (orcamento, evento, auditoria) = Orcamento(venda, banco.Relogio.Agora);
        await repo.EncerrarComoOrcamentoAsync(venda, orcamento, evento, auditoria, Ct);
        var consultas = new ConsultasVendaLocal(banco.Fabrica);

        // O erro temporário (a fila tenta de novo), o recusado pela nuvem (erro ou retido) e o descartado no ERP: nenhum traz o
        // número, a linha local fica com o código 0 e nenhum outro orçamento nasce.
        await MarcarEventoAsync(banco, orcamento.Id, status, resultado);

        Assert.Null(await consultas.NumeroDoOrcamentoCriadoAsync(orcamento.Id, Ct));
        Assert.Equal(1L, banco.Escalar("select count(*) from orcamentos"));
        Assert.Equal((long)ConsultasVendaLocal.CodigoOrcamentoPendente, banco.Escalar("select codigo from orcamentos"));
        Assert.Equal(string.Empty, banco.Escalar("select codigo from vendas_orcamento_locais"));
        var recusados = await consultas.OrcamentosCriadosRecusadosAsync([orcamento.Id], Ct);
        Assert.Equal(descartado, recusados.TryGetValue(orcamento.Id, out var d) ? d : null);
    }

    [Fact]
    public async Task Com_eventos_na_frente_o_numero_so_chega_com_o_resultado_do_proprio_evento()
    {
        var (banco, repo, venda) = await VendaAbertaAsync();
        using var _ = banco;
        var agora = banco.Relogio.Agora;
        // Um evento de outro agregado na frente da fila (sequência 1), já confirmado com um "codigo" no resultado: não é o do
        // orçamento e não pode virar o número dele.
        var outro = Guid.CreateVersion7();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            db.EventosSaida.Add(new EventoSaida
            {
                Id = Guid.CreateVersion7(),
                SequenciaTerminal = 1,
                Tipo = "orcamento.convertido",
                VersaoSchema = 1,
                AgregadoTipo = "orcamento",
                AgregadoId = outro,
                OcorridoEm = agora,
                CriadoEm = agora,
                Payload = "{}",
                PayloadSha256 = new string('0', 64),
                Status = StatusEventoSaida.Pendente,
            });
            db.SequenciasLocais.Add(new SequenciaLocal { Chave = SequenciaLocal.Evento, UltimoValor = 1 });
            await db.SaveChangesAsync(Ct);
        }

        var (orcamento, evento, auditoria) = Orcamento(venda, agora);
        await repo.EncerrarComoOrcamentoAsync(venda, orcamento, evento, auditoria, Ct);
        var consultas = new ConsultasVendaLocal(banco.Fabrica);
        Assert.Equal(2L, banco.Escalar($"select sequencia_terminal from eventos_saida where agregado_id = '{orcamento.Id:D}'"));

        // A fila sobe só o da frente (o lote parou nele): o do orçamento continua pendente.
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var frente = await db.EventosSaida.SingleAsync(e => e.AgregadoId == outro, Ct);
            frente.Status = StatusEventoSaida.Confirmado;
            frente.Resultado = """{"orcamento_id":"x","codigo":77}""";
            await db.SaveChangesAsync(Ct);
        }

        Assert.Null(await consultas.NumeroDoOrcamentoCriadoAsync(orcamento.Id, Ct));

        // O ciclo seguinte sobe o do orçamento: o número chega.
        await MarcarEventoAsync(banco, orcamento.Id, StatusEventoSaida.Confirmado, $$"""{"orcamento_id":"{{orcamento.Id}}","codigo":321}""");
        Assert.Equal(321, await consultas.NumeroDoOrcamentoCriadoAsync(orcamento.Id, Ct));
    }

    [Fact]
    public async Task A_venda_encerrada_fica_fora_do_resumo_do_F12_e_da_subida()
    {
        var sessao = Guid.CreateVersion7();
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        await using (var inicio = banco.Fabrica.CreateDbContext())
        {
            // A sessão aberta da venda (sem o caixa.aberto: a subida do teste é só a do orçamento).
            inicio.SessoesCaixa.Add(new SessaoCaixaRegistro
            {
                Id = sessao,
                LojaId = Contexto.LojaId,
                CaixaId = Contexto.CaixaId,
                NumeroCaixa = 2,
                TerminalId = Contexto.TerminalId,
                OperadorId = Operador,
                DiaOperacional = DateOnly.FromDateTime(banco.Relogio.Agora.UtcDateTime),
                AbertaEm = banco.Relogio.Agora,
                FundoTroco = 0m,
            });
            await inicio.SaveChangesAsync(Ct);
        }

        var (_, repo, venda) = await VendaAbertaAsync(Contexto with { SessaoCaixaId = sessao }, banco);
        var (orcamento, evento, auditoria) = Orcamento(venda, banco.Relogio.Agora);
        await repo.EncerrarComoOrcamentoAsync(venda, orcamento, evento, auditoria, Ct);
        var agora = banco.Relogio.Agora;

        var resumo = await new RepositorioCaixa(banco.Fabrica, banco.Relogio)
            .ResumoDiarioAsync(new PeriodoResumo(agora.AddDays(-1), agora.AddDays(1), "teste"), valoresOcultos: false, Ct);
        Assert.Equal((0, 0m, 0, 0m, 0), (resumo.QtdVendas, resumo.TotalVendas, resumo.QtdCanceladas, resumo.TotalCanceladas, resumo.QtdItensCancelados));
        Assert.Empty(await new ConsultasHistoricoLocal(banco.Fabrica).VendasDaSessaoAsync(sessao, ct: Ct));
        Assert.False(await new RepositorioCaixa(banco.Fabrica, banco.Relogio).VendaPendenteAsync(sessao, Ct));
        // A subida: só o evento do orçamento (nenhum da venda, com o agregado dela).
        await using var db = banco.Fabrica.CreateDbContext();
        Assert.Empty(await db.EventosSaida.AsNoTracking().Where(e => e.AgregadoId == venda.Id).ToListAsync(Ct));
        Assert.Equal(["orcamento.criado_no_caixa"], await db.EventosSaida.AsNoTracking()
            .Where(e => ConsultasSincronizacaoLocal.StatusAEnviar.Contains(e.Status)).Select(e => e.Tipo).ToListAsync(Ct));
    }

    [Fact]
    public async Task O_pendente_vem_primeiro_na_lista_do_F9()
    {
        var (banco, repo, venda) = await VendaAbertaAsync();
        using var _ = banco;
        var agora = banco.Relogio.Agora;
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            db.Set<OrcamentoRegistro>().Add(new OrcamentoRegistro
            {
                Id = Guid.CreateVersion7(),
                Codigo = 900,
                LojaId = Contexto.LojaId,
                Nome = "DO ERP",
                Data = DateOnly.FromDateTime(agora.UtcDateTime),
                DiasValidade = 7,
                ValidoAte = DateOnly.FromDateTime(agora.UtcDateTime).AddDays(7),
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 3,
            });
            await db.SaveChangesAsync(Ct);
        }

        var (orcamento, evento, auditoria) = Orcamento(venda, agora);
        await repo.EncerrarComoOrcamentoAsync(venda, orcamento, evento, auditoria, Ct);

        var abertos = await new ConsultasVendaLocal(banco.Fabrica).OrcamentosAbertosAsync(Contexto.LojaId, Ct);
        Assert.Equal([0, 900], abertos.Select(o => o.Codigo));
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData("", null)]
    [InlineData("{}", null)]
    [InlineData("não é json", null)]
    [InlineData("""{"codigo":"12"}""", null)]
    [InlineData("""{"codigo":0}""", null)]
    [InlineData("""{"orcamento_id":"x","codigo":42,"ja_existia":true}""", 42)]
    public void Codigo_do_resultado(string? resultado, int? esperado) =>
        Assert.Equal(esperado, ConsultasVendaLocal.CodigoDoResultado(resultado));
}
