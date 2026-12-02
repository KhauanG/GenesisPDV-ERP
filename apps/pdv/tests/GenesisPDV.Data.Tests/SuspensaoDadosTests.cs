using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Repositorios;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// A venda suspensa no banco local (PDV 22.3, critérios 22.4; Fase 3, F3-B23; README › decisão 110): o status
/// <c>suspensa</c> em <c>vendas</c> e a linha só local de <c>vendas_suspensas_locais</c>, gravados num commit; a suspensa
/// sobrevive ao reinício do aplicativo e à migração sobre o banco da <c>FaseTres</c>, o limite é contado na transação, a
/// recuperação a devolve à tela e o encerramento apaga a linha local.
/// </summary>
public class SuspensaoDadosTests
{
    private static readonly Guid Sessao = Guid.CreateVersion7();
    private static readonly ContextoVenda Contexto = new(Guid.CreateVersion7(), Guid.CreateVersion7(), 1, Guid.CreateVersion7(), 2, Sessao);
    private static readonly FormaPagamentoInfo Dinheiro = new(Guid.CreateVersion7(), "Dinheiro", "01", "dinheiro", PermiteTroco: true);
    private static readonly Guid Operador = Guid.CreateVersion7();
    private static readonly Guid OutroOperador = Guid.CreateVersion7();

    /// <summary>A última migração antes desta (o banco da onda R3 até o F3-B22: <c>FaseTres</c> e as locais do PR-19).</summary>
    private const string MigracaoAnterior = "20261127204335_GeladoParcelado";

    private static ProdutoResolvido Produto(decimal preco) =>
        new(new ProdutoVenda(Guid.CreateVersion7(), 1, null, "ÁGUA CRYSTAL 500ML", "UN", preco));

    private static async Task<Venda> VendaSuspensaAsync(RepositorioVendas repo, IRelogio relogio, int? limite = null, params decimal[] precos)
    {
        var ct = TestContext.Current.CancellationToken;
        var agora = relogio.Agora;
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(ct), Contexto, Operador, agora);
        foreach (var preco in precos.DefaultIfEmpty(3.49m))
        {
            venda.AdicionarItem(Produto(preco), 2m, "7891149103102", agora);
        }

        await repo.SalvarEmAndamentoAsync(venda, ct: ct);
        venda.Suspender();
        await repo.SuspenderAsync(venda, Operador, limite, [new RegistroAuditoria("venda_suspensa", Operador, "venda", venda.Id, "Venda suspensa")], ct);
        return venda;
    }

    [Fact]
    public async Task Suspensa_sai_da_tela_sobrevive_ao_reinicio_e_volta_como_estava()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var ct = TestContext.Current.CancellationToken;
        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var venda = await VendaSuspensaAsync(repo, banco.Relogio, null, 3.49m, 10m);

        Assert.Null(await repo.ObterVendaAtualAsync(ct));
        Assert.Equal("suspensa", banco.Escalar($"select status from vendas where id = '{venda.Id}'"));
        Assert.Equal(1L, banco.Escalar($"select count(*) from vendas_suspensas_locais where venda_id = '{venda.Id}'"));
        Assert.Equal(1L, banco.Escalar($"select count(*) from log_auditoria_local where acao = 'venda_suspensa' and registro_id = '{venda.Id}'"));
        // O snapshot da primeira inclusão fica: a recuperada sai com os preços de quando foi suspensa (F3-Q29 = (A)).
        Assert.Equal(2L, banco.Escalar($"select count(*) from produtos_venda_snapshot where venda_id = '{venda.Id}'"));

        // "Reinício": outro repositório e outra fábrica sobre o mesmo arquivo.
        SqliteConnection.ClearAllPools();
        var reaberto = new RepositorioVendas(new FabricaPdvDb(banco.Caminhos.ArquivoBanco), banco.Relogio);
        var suspensa = Assert.Single(await reaberto.SuspensasAsync(ct));
        Assert.Equal(venda.Id, suspensa.Id);
        Assert.Equal(venda.NumeroExibicao, suspensa.NumeroExibicao);
        Assert.Equal(venda.Total, suspensa.Total);
        Assert.Equal(2, suspensa.Itens);
        Assert.Equal(Operador, suspensa.SuspensaPorId);
        Assert.Equal(Sessao, suspensa.SessaoCaixaId);
        Assert.False(suspensa.TemPagamento);
        Assert.False(suspensa.AntigaEm(banco.Relogio.Agora));
        Assert.True(suspensa.AntigaEm(suspensa.SuspensaEm.AddHours(24).AddSeconds(1)));

        var lida = (await reaberto.ObterAsync(venda.Id, ct))!;
        lida.RegistrarProdutos(await reaberto.ObterSnapshotsAsync(venda.Id, ct), null, banco.Relogio.Agora);
        lida.Recuperar(OutroOperador, Sessao);
        await reaberto.RecuperarSuspensaAsync(lida, new RegistroAuditoria("venda_recuperada", OutroOperador, "venda", venda.Id, "Venda recuperada"), ct);

        var naTela = (await reaberto.ObterVendaAtualAsync(ct))!;
        Assert.Equal(venda.Id, naTela.Id);
        Assert.Equal(StatusVenda.EmAndamento, naTela.Status);
        Assert.Equal(venda.Total, naTela.Total);
        Assert.Equal(OutroOperador, naTela.OperadorId);
        Assert.Empty(await reaberto.SuspensasAsync(ct));
        Assert.Equal(0L, banco.Escalar("select count(*) from vendas_suspensas_locais"));
    }

    [Fact]
    public async Task Limite_de_vendas_em_aberto_e_contado_na_transacao_e_zero_nao_deixa_suspender()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var ct = TestContext.Current.CancellationToken;
        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        await VendaSuspensaAsync(repo, banco.Relogio, limite: 2);
        await VendaSuspensaAsync(repo, banco.Relogio, limite: 2);

        // A tela troca a mensagem pela que tem a tecla do mapa da loja (o repositório não a conhece).
        var erro = await Assert.ThrowsAsync<LimiteSuspensasException>(() => VendaSuspensaAsync(repo, banco.Relogio, limite: 2));
        Assert.Equal((2, RepositorioVendas.MensagemLimiteSuspensas(2)), (erro.Limite, erro.Message));
        // A terceira ficou na tela, em andamento, sem a linha local.
        var naTela = (await repo.ObterVendaAtualAsync(ct))!;
        Assert.Equal(StatusVenda.EmAndamento, naTela.Status);
        Assert.Equal(2, (await repo.SuspensasAsync(ct)).Count);
        Assert.Equal(2L, banco.Escalar("select count(*) from vendas_suspensas_locais"));

        var zero = await Assert.ThrowsAsync<RegraNegocioException>(() => VendaSuspensaAsync(repo, banco.Relogio, limite: 0));
        Assert.Equal(RepositorioVendas.MensagemSuspensaoDesligada, zero.Message);

        // Sem limite (nulo), suspende a terceira.
        naTela.Suspender();
        await repo.SuspenderAsync(naTela, Operador, null, null, ct);
        Assert.Equal(3, (await repo.SuspensasAsync(ct)).Count);
    }

    [Fact]
    public async Task Recuperacao_recusa_com_outra_venda_na_tela_e_a_suspensa_cancelada_perde_a_linha_local()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var ct = TestContext.Current.CancellationToken;
        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var suspensa = await VendaSuspensaAsync(repo, banco.Relogio);

        var outra = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(ct), Contexto, Operador, banco.Relogio.Agora);
        outra.AdicionarItem(Produto(1m), 1m, "1", banco.Relogio.Agora);
        await repo.SalvarEmAndamentoAsync(outra, ct: ct);

        var lida = (await repo.ObterAsync(suspensa.Id, ct))!;
        lida.Recuperar(Operador, Sessao);
        var erro = await Assert.ThrowsAsync<RegraNegocioException>(() => repo.RecuperarSuspensaAsync(lida, null, ct));
        Assert.Equal(RepositorioVendas.MensagemOutraVendaNaTela, erro.Message);
        Assert.Equal("suspensa", banco.Escalar($"select status from vendas where id = '{suspensa.Id}'"));

        // Cancelada a da tela, a suspensa é cancelada (pela lista: recupera e cancela) e a linha local sai.
        outra.Cancelar(Operador, "cliente desistiu da compra", banco.Relogio.Agora);
        await repo.EncerrarAsync(outra, null, ct: ct);
        var segundaLeitura = (await repo.ObterAsync(suspensa.Id, ct))!;
        await repo.RecuperarSuspensaAsync(lida, null, ct);
        lida.Cancelar(Operador, "cliente não voltou ao caixa", banco.Relogio.Agora);
        await repo.EncerrarAsync(lida, null, ct: ct);
        Assert.Equal("cancelada", banco.Escalar($"select status from vendas where id = '{suspensa.Id}'"));
        Assert.Equal(0L, banco.Escalar("select count(*) from vendas_suspensas_locais"));

        // A recuperação da que não está mais suspensa no banco (lida antes de a outra recuperação a resolver) é recusada.
        segundaLeitura.Recuperar(Operador, Sessao);
        var resolvida = await Assert.ThrowsAsync<RegraNegocioException>(() => repo.RecuperarSuspensaAsync(segundaLeitura, null, ct));
        Assert.Contains("não está mais suspensa", resolvida.Message);
    }

    [Fact]
    public async Task Suspensa_com_dinheiro_lancado_fica_com_o_pagamento()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var ct = TestContext.Current.CancellationToken;
        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var agora = banco.Relogio.Agora;
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(ct), Contexto, Operador, agora);
        venda.AdicionarItem(Produto(30m), 1m, "1", agora);
        venda.IniciarPagamento();
        venda.LancarPagamento(Dinheiro, 10m, agora);
        await repo.SalvarEmAndamentoAsync(venda, ct: ct);
        venda.Suspender();
        await repo.SuspenderAsync(venda, Operador, null, null, ct);

        var suspensa = Assert.Single(await repo.SuspensasAsync(ct));
        Assert.True(suspensa.TemPagamento);
        var lida = (await repo.ObterAsync(venda.Id, ct))!;
        Assert.Equal(10m, lida.Pago);
        Assert.Throws<RegraNegocioException>(() => lida.Recuperar(Operador, Guid.CreateVersion7()));
    }

    [Fact]
    public async Task Migracao_sobre_o_banco_anterior_preserva_a_venda_e_lista_a_suspensa_sem_a_linha_local()
    {
        using var banco = new BancoTemporario();
        var ct = TestContext.Current.CancellationToken;
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.GetService<IMigrator>().MigrateAsync(MigracaoAnterior, ct);
        }

        // A venda em andamento do banco antes da atualização (a 0.13.0 nunca grava "suspensa"; a linha suspensa simula o
        // banco restaurado de uma versão de teste sem a tabela local).
        var repoAntes = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var agora = banco.Relogio.Agora;
        var venda = Venda.Iniciar(Guid.CreateVersion7(), 41, Contexto, Operador, agora);
        venda.AdicionarItem(Produto(5m), 1m, "1", agora);
        await repoAntes.SalvarEmAndamentoAsync(venda, ct: ct);
        var legado = Venda.Iniciar(Guid.CreateVersion7(), 40, Contexto, Operador, agora);
        legado.AdicionarItem(Produto(7m), 1m, "1", agora);
        await repoAntes.SalvarEmAndamentoAsync(legado, ct: ct);
        await repoAntes.SalvarEmAndamentoAsync(venda, ct: ct);
        using (var conexao = banco.AbrirConexao())
        {
            using var cmd = conexao.CreateCommand();
            cmd.CommandText = $"update vendas set status = 'suspensa' where id = '{legado.Id}'";
            cmd.ExecuteNonQuery();
        }

        var resultado = await banco.InicializarAsync();
        Assert.Contains(resultado.MigracoesAplicadas, m => m.EndsWith("_VendasSuspensas", StringComparison.Ordinal));
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            Assert.Empty(await db.Database.GetPendingMigrationsAsync(ct));
        }

        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        Assert.Equal(venda.Id, (await repo.ObterVendaAtualAsync(ct))!.Id);
        var semLinha = Assert.Single(await repo.SuspensasAsync(ct));
        Assert.Equal(legado.Id, semLinha.Id);
        Assert.Null(semLinha.SuspensaPorId);

        // A da tela é suspensa normalmente depois da migração.
        var atual = (await repo.ObterVendaAtualAsync(ct))!;
        atual.Suspender();
        await repo.SuspenderAsync(atual, Operador, 3, null, ct);
        Assert.Equal(2, (await repo.SuspensasAsync(ct)).Count);
    }
}
