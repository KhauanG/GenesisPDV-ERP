using System.Text.Json.Nodes;
using GenesisPDV.Core.Credito;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// A base local do crédito no caixa (Fase 4, F4-B26; MD 4.5; SYNC 14.1): a estimativa do crédito em aberto (o espelho
/// <c>saldos_credito_pessoas</c> mais as vendas a prazo e os recebimentos deste caixa não refletidos, pela versão da linha
/// e pelo cursor do fluxo <c>pessoas</c>), o limite (da pessoa, o padrão da empresa e o do cadastro rápido), a pessoa como
/// a verificação a lê e as parcelas do espelho para o recebimento.
/// </summary>
public class CreditoLocalDadosTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly Guid Caderneta = Guid.CreateVersion7();
    private static readonly Guid Dinheiro = Guid.CreateVersion7();
    private static readonly Guid FormaFuncionario = Guid.CreateVersion7();
    private static readonly Guid Boleto = Guid.CreateVersion7();

    private static long _sequencia;
    private static long _numero;

    [Fact]
    public async Task Venda_a_prazo_nao_refletida_soma_e_sai_quando_a_linha_ou_o_cursor_a_refletem()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        var cliente = await PessoaAsync(banco, limite: 500m);
        var outro = await PessoaAsync(banco, limite: 500m);
        await SaldoAsync(banco, cliente, saldoAberto: 100m, versao: 1_000, cursor: 1_000);

        var e = await consultas.EstimativaAsync(cliente, Ct);
        Assert.Equal((500m, OrigemLimiteCredito.Pessoa, 100m, 0m, 400m), (e.Limite, e.OrigemLimite, e.SaldoAberto, e.VendasNaoRefletidas, e.Disponivel));

        // A venda a prazo pendente de R$ 80,00 soma; o dinheiro da mesma pessoa e a caderneta de outra não.
        var (venda, finalizacao) = await VendaAsync(banco, StatusVenda.Finalizada, (Caderneta, 80m, cliente), (Dinheiro, 15m, cliente), (Caderneta, 33m, outro));
        e = await consultas.EstimativaAsync(cliente, Ct);
        Assert.Equal((80m, 180m, 320m), (e.VendasNaoRefletidas, e.EmAberto, e.Disponivel));

        // Confirmada e o espelho antigo (linha 1000 ≤ versao_nuvem 1100; cursor 1000 < fim 1150): continua somando.
        await ConfirmarAsync(banco, finalizacao!.Value, 1_100, 1_150);
        Assert.Equal(80m, (await consultas.EstimativaAsync(cliente, Ct)).VendasNaoRefletidas);

        // A linha recalculada (versão 1200 > 1100) já tem a venda: refletida pela versão da linha, com o cursor parado.
        await SaldoAsync(banco, cliente, saldoAberto: 180m, versao: 1_200, cursor: 1_000);
        e = await consultas.EstimativaAsync(cliente, Ct);
        Assert.Equal((0m, 180m, 320m), (e.VendasNaoRefletidas, e.EmAberto, e.Disponivel));

        // A venda cancelada aqui depois de refletir: o cancelamento pendente tira o valor do aberto; o descartado não.
        await EventoAsync(banco, "venda.cancelada", venda, "{}");
        Assert.Equal(-80m, (await consultas.EstimativaAsync(cliente, Ct)).VendasNaoRefletidas);
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            (await db.EventosSaida.SingleAsync(x => x.Tipo == "venda.cancelada", Ct)).Resultado = """{"descartado":true}""";
            await db.SaveChangesAsync(Ct);
        }

        Assert.Equal(0m, (await consultas.EstimativaAsync(cliente, Ct)).VendasNaoRefletidas);
    }

    /// <summary>
    /// A finalização que o ERP descartou não ocupa o limite (o evento não é purgado, mas a venda não gerou crédito); a
    /// rejeitada continua somando (a venda aconteceu e a nuvem não a tem).
    /// </summary>
    [Fact]
    public async Task Finalizacao_descartada_nao_conta_e_a_rejeitada_continua_somando()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        var cliente = await PessoaAsync(banco, limite: 500m);
        await SaldoAsync(banco, cliente, saldoAberto: 0m, versao: 1_000, cursor: 1_000);
        var (_, descartada) = await VendaAsync(banco, StatusVenda.Finalizada, (Caderneta, 70m, cliente));
        var (_, rejeitada) = await VendaAsync(banco, StatusVenda.Finalizada, (Caderneta, 30m, cliente));
        Assert.Equal(100m, (await consultas.EstimativaAsync(cliente, Ct)).VendasNaoRefletidas);

        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var d = await db.EventosSaida.SingleAsync(x => x.Id == descartada!.Value, Ct);
            (d.Status, d.VersaoNuvem, d.VersaoNuvemFim, d.Resultado) = (StatusEventoSaida.Confirmado, 1_100, 1_150, """{"descartado":true}""");
            var r = await db.EventosSaida.SingleAsync(x => x.Id == rejeitada!.Value, Ct);
            (r.Status, r.Resultado) = (StatusEventoSaida.Rejeitado, """{"codigo":"payload_invalido"}""");
            await db.SaveChangesAsync(Ct);
        }

        Assert.Equal(30m, (await consultas.EstimativaAsync(cliente, Ct)).VendasNaoRefletidas);
    }

    /// <summary>
    /// As três marcas de crédito do espelho contam (a caderneta, o funcionário e o boleto) e, com a forma fora do espelho
    /// (excluída ou ainda não descida), o <c>tipo_forma</c> gravado no pagamento decide: o crediário conta, o dinheiro não.
    /// </summary>
    [Fact]
    public async Task Marcas_de_credito_e_o_tipo_gravado_sem_a_forma_no_espelho()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        var cliente = await PessoaAsync(banco, limite: 1_000m);
        await SaldoAsync(banco, cliente, saldoAberto: 0m, versao: 1_000, cursor: 1_000);

        await VendaAsync(banco, StatusVenda.Finalizada, (FormaFuncionario, TiposFormaCredito.CreditoFuncionario, 40m, cliente), (Boleto, TiposFormaCredito.Boleto, 60m, cliente));
        Assert.Equal(100m, (await consultas.EstimativaAsync(cliente, Ct)).VendasNaoRefletidas);

        await VendaAsync(banco, StatusVenda.Finalizada, (Guid.CreateVersion7(), TiposFormaCredito.Crediario, 25m, cliente), (Guid.CreateVersion7(), "dinheiro", 500m, cliente));
        Assert.Equal(125m, (await consultas.EstimativaAsync(cliente, Ct)).VendasNaoRefletidas);
    }

    /// <summary>A venda a prazo lançada para um alias da pessoa (a fundida no ERP) soma no grupo da canônica.</summary>
    [Fact]
    public async Task Venda_de_um_alias_soma_na_pessoa_canonica()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        var canonica = await PessoaAsync(banco, limite: 300m);
        var alias = Guid.CreateVersion7();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var agora = DateTimeOffset.UtcNow;
            db.Set<PessoaAliasRegistro>().Add(new PessoaAliasRegistro
            {
                Id = Guid.CreateVersion7(),
                AliasId = alias,
                PessoaId = canonica,
                Motivo = "fusao",
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
            await db.SaveChangesAsync(Ct);
        }

        await SaldoAsync(banco, canonica, saldoAberto: 100m, versao: 1_000, cursor: 1_000);
        await VendaAsync(banco, StatusVenda.Finalizada, (Caderneta, 45m, alias));
        var e = await consultas.EstimativaAsync(canonica, Ct);
        Assert.Equal((45m, 145m, 155m), (e.VendasNaoRefletidas, e.EmAberto, e.Disponivel));
    }

    /// <summary>O atraso conta no fuso da empresa do espelho (o da nuvem), não no da loja; sem a linha, Brasília.</summary>
    [Fact]
    public async Task Estimativa_leva_o_fuso_da_empresa()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        var cliente = await PessoaAsync(banco, limite: 100m);
        Assert.Equal("America/Sao_Paulo", (await consultas.EstimativaAsync(cliente, Ct)).FusoEmpresa);

        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var agora = DateTimeOffset.UtcNow;
            db.Set<EmpresaRegistro>().Add(new EmpresaRegistro
            {
                Id = Guid.CreateVersion7(),
                Unica = true,
                Codigo = 1,
                RazaoSocial = "EMPRESA DE TESTE",
                Cnpj = "11222333000181",
                FusoHorario = "America/Manaus",
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
            db.Lojas.Add(new LojaRegistro
            {
                Id = Guid.CreateVersion7(),
                Codigo = 1,
                Nome = "LOJA DE TESTE",
                Cnpj = "11222333000181",
                FusoHorario = "America/Rio_Branco",
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
            await db.SaveChangesAsync(Ct);
        }

        Assert.Equal("America/Manaus", (await consultas.EstimativaAsync(cliente, Ct)).FusoEmpresa);
    }

    [Fact]
    public async Task Refletida_pelo_cursor_e_a_venda_aberta_ocupa_o_limite()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        var cliente = await PessoaAsync(banco, limite: 300m);
        await SaldoAsync(banco, cliente, saldoAberto: 0m, versao: 1_000, cursor: 1_000);

        var (_, finalizacao) = await VendaAsync(banco, StatusVenda.Finalizada, (Caderneta, 50m, cliente));
        await ConfirmarAsync(banco, finalizacao!.Value, 1_100, 1_150);
        await SaldoAsync(banco, cliente, saldoAberto: 50m, versao: 1_000, cursor: 1_150);
        Assert.Equal((0m, 50m), Par(await consultas.EstimativaAsync(cliente, Ct)));

        // A venda ainda aberta com o pagamento a prazo aprovado já ocupa o limite (como o vale); o removido (Del) não.
        var (aberta, _) = await VendaAsync(banco, StatusVenda.EmPagamento, (Caderneta, 20m, cliente), (Caderneta, 99m, cliente));
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var removido = await db.PagamentosVenda.SingleAsync(p => p.VendaId == aberta && p.Valor == 99m, Ct);
            removido.Status = StatusPagamento.Cancelado;
            await db.SaveChangesAsync(Ct);
        }

        Assert.Equal((20m, 70m), Par(await consultas.EstimativaAsync(cliente, Ct)));

        // A venda cancelada antes de refletir (finalizada pendente e o cancelamento): não ocupa nada.
        var (cancelada, _) = await VendaAsync(banco, StatusVenda.Cancelada, (Caderneta, 40m, cliente));
        await EventoAsync(banco, "venda.cancelada", cancelada, "{}");
        Assert.Equal((20m, 70m), Par(await consultas.EstimativaAsync(cliente, Ct)));
    }

    [Fact]
    public async Task Relogio_do_caixa_e_o_calculado_em_nao_decidem_o_refletido()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        var cliente = await PessoaAsync(banco, limite: 300m);
        await SaldoAsync(banco, cliente, saldoAberto: 10m, versao: 1_000, cursor: 1_000);
        await VendaAsync(banco, StatusVenda.Finalizada, (Caderneta, 25m, cliente));
        var antes = await consultas.EstimativaAsync(cliente, Ct);

        // O calculado_em um ano à frente (o caixa atrasado, ou a nuvem adiantada): nada muda no aberto.
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var linha = await db.Set<SaldoCreditoPessoaRegistro>().SingleAsync(s => s.PessoaId == cliente, Ct);
            linha.CalculadoEm = DateTimeOffset.UtcNow.AddYears(1);
            await db.SaveChangesAsync(Ct);
        }

        var depois = await consultas.EstimativaAsync(cliente, Ct);
        Assert.Equal((35m, 265m), (antes.EmAberto, antes.Disponivel));
        Assert.Equal((antes.EmAberto, antes.Disponivel, antes.VendasNaoRefletidas), (depois.EmAberto, depois.Disponivel, depois.VendasNaoRefletidas));
    }

    [Fact]
    public async Task Recebimento_nao_refletido_soma_ao_disponivel_e_o_cancelamento_devolve()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        var cliente = await PessoaAsync(banco, limite: 200m);
        await SaldoAsync(banco, cliente, saldoAberto: 150m, versao: 1_000, cursor: 1_000);

        // Só o principal abate (os juros e a multa não são do saldo); o recebimento de outra pessoa não entra.
        var recebimento = Guid.CreateVersion7();
        var recebido = await EventoAsync(banco, "crediario.recebido", recebimento, Recebido(cliente, ("30.00", "1.20", "2.00"), ("10.00", "0.00", "0.00")));
        await EventoAsync(banco, "crediario.recebido", Guid.CreateVersion7(), Recebido(Guid.CreateVersion7(), ("99.00", "0.00", "0.00")));
        var e = await consultas.EstimativaAsync(cliente, Ct);
        Assert.Equal((40m, 110m, 90m), (e.RecebimentosNaoRefletidos, e.EmAberto, e.Disponivel));

        // Cancelado antes de refletir: não abate nada.
        var cancelamento = await EventoAsync(banco, "crediario.recebimento_cancelado", recebimento, "{}");
        Assert.Equal(0m, (await consultas.EstimativaAsync(cliente, Ct)).RecebimentosNaoRefletidos);

        // Refletido pelo cursor (a linha já abateu: 110) e o cancelamento pendente: o valor volta ao aberto.
        await ConfirmarAsync(banco, recebido, 1_100, 1_150);
        await SaldoAsync(banco, cliente, saldoAberto: 110m, versao: 1_000, cursor: 1_150);
        e = await consultas.EstimativaAsync(cliente, Ct);
        Assert.Equal((-40m, 150m, 50m), (e.RecebimentosNaoRefletidos, e.EmAberto, e.Disponivel));

        // O cancelamento refletido (a linha voltou a 150): nada pendente.
        await ConfirmarAsync(banco, cancelamento, 1_200, 1_250);
        await SaldoAsync(banco, cliente, saldoAberto: 150m, versao: 1_000, cursor: 1_250);
        e = await consultas.EstimativaAsync(cliente, Ct);
        Assert.Equal((0m, 150m), (e.RecebimentosNaoRefletidos, e.EmAberto));
    }

    [Fact]
    public async Task Limite_da_pessoa_padrao_da_empresa_cadastro_local_e_desconhecida()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        var semLimite = await PessoaAsync(banco, limite: null);
        var local = Guid.CreateVersion7();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            db.PessoasLocais.Add(new PessoaLocalRegistro
            {
                Id = local,
                Tipo = "PF",
                Nome = "CLIENTE DO CAIXA",
                CpfCnpj = "11144477735",
                CriadoEm = DateTimeOffset.UtcNow,
                CriadoPorId = Guid.CreateVersion7(),
            });
            await db.SaveChangesAsync(Ct);
        }

        // Sem as chaves: os padrões do catálogo (0,00 = sem fiado).
        Assert.Equal((0m, OrigemLimiteCredito.PadraoEmpresa), Limite(await consultas.EstimativaAsync(semLimite, Ct)));
        Assert.Equal((0m, OrigemLimiteCredito.CadastroLocal), Limite(await consultas.EstimativaAsync(local, Ct)));
        Assert.Equal((0m, OrigemLimiteCredito.Desconhecida), Limite(await consultas.EstimativaAsync(Guid.CreateVersion7(), Ct)));

        await ConfiguracaoAsync(banco, ChavesConfiguracao.LimiteCreditoPadrao, "\"250.00\"");
        await ConfiguracaoAsync(banco, ChavesConfiguracao.LimitePadraoClientePdv, "\"50.00\"");
        Assert.Equal((250m, OrigemLimiteCredito.PadraoEmpresa), Limite(await consultas.EstimativaAsync(semLimite, Ct)));
        var doLocal = await consultas.EstimativaAsync(local, Ct);
        Assert.Equal((50m, OrigemLimiteCredito.CadastroLocal, 50m), (doLocal.Limite, doLocal.OrigemLimite, doLocal.Disponivel));

        var pessoa = await consultas.PessoaAsync(local, Ct);
        Assert.NotNull(pessoa);
        Assert.True(pessoa.CadastroLocal);
        Assert.Equal(("11144477735", false, false), (pessoa.CpfCnpj, pessoa.Funcionario, pessoa.BloqueadaCredito));
        Assert.Null(await consultas.PessoaAsync(Guid.CreateVersion7(), Ct));
    }

    [Fact]
    public async Task Cadastro_local_incorporado_soma_no_definitivo_com_o_limite_da_pessoa()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        var definitiva = await PessoaAsync(banco, limite: 400m);
        var local = Guid.CreateVersion7();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            db.PessoasLocais.Add(new PessoaLocalRegistro
            {
                Id = local,
                Tipo = "PF",
                Nome = "CLIENTE DO CAIXA",
                CpfCnpj = "11144477735",
                CriadoEm = DateTimeOffset.UtcNow,
                CriadoPorId = Guid.CreateVersion7(),
                Status = StatusPessoaLocal.Incorporada,
                PessoaIdFinal = definitiva,
            });
            await db.SaveChangesAsync(Ct);
        }

        await SaldoAsync(banco, definitiva, saldoAberto: 100m, versao: 1_000, cursor: 1_000);
        await VendaAsync(banco, StatusVenda.Finalizada, (Caderneta, 60m, local));
        foreach (var id in new[] { local, definitiva })
        {
            var e = await consultas.EstimativaAsync(id, Ct);
            Assert.Equal((definitiva, 400m, OrigemLimiteCredito.Pessoa, 160m), (e.PessoaId, e.Limite, e.OrigemLimite, e.EmAberto));
        }
    }

    [Fact]
    public async Task Pessoa_com_a_categoria_funcionario_e_o_usuario_do_operador()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        var funcionario = await PessoaAsync(banco, limite: 100m);
        var cliente = await PessoaAsync(banco, limite: 100m);
        var usuario = Guid.CreateVersion7();
        var agora = DateTimeOffset.UtcNow;
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            db.Set<PessoaCategoriaRegistro>().Add(new PessoaCategoriaRegistro
            {
                Id = Guid.CreateVersion7(),
                PessoaId = funcionario,
                Categoria = ConsultasCreditoLocal.CategoriaFuncionario,
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
            // A categoria excluída não vale.
            db.Set<PessoaCategoriaRegistro>().Add(new PessoaCategoriaRegistro
            {
                Id = Guid.CreateVersion7(),
                PessoaId = cliente,
                Categoria = ConsultasCreditoLocal.CategoriaFuncionario,
                CriadoEm = agora,
                AtualizadoEm = agora,
                ExcluidoEm = agora,
                Versao = 2,
            });
            db.Usuarios.Add(new UsuarioRegistro
            {
                Id = usuario,
                Codigo = 7,
                Nome = "OPERADOR",
                Login = "operador",
                Ativo = true,
                PessoaId = funcionario,
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
            await db.SaveChangesAsync(Ct);
        }

        Assert.True((await consultas.PessoaAsync(funcionario, Ct))!.Funcionario);
        Assert.False((await consultas.PessoaAsync(cliente, Ct))!.Funcionario);
        Assert.True(await consultas.PessoaDoUsuarioAsync(usuario, funcionario, Ct));
        Assert.False(await consultas.PessoaDoUsuarioAsync(usuario, cliente, Ct));
        Assert.False(await consultas.PessoaDoUsuarioAsync(Guid.CreateVersion7(), funcionario, Ct));
    }

    [Fact]
    public async Task Chaves_do_credito_e_as_parcelas_do_espelho_para_o_recebimento()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasCreditoLocal(banco.Fabrica);
        Assert.Equal(ConfiguracaoCredito.Padrao, await consultas.ConfiguracaoAsync(Ct));

        await ConfiguracaoAsync(banco, ChavesConfiguracao.DiasBloqueioAtraso, "45");
        await ConfiguracaoAsync(banco, ChavesConfiguracao.CrediarioExigeOnline, "true");
        await ConfiguracaoAsync(banco, ChavesConfiguracao.CrediarioExigeSenhaCliente, "true");
        await ConfiguracaoAsync(banco, ChavesConfiguracao.JurosMesPct, "\"2.5\"");
        await ConfiguracaoAsync(banco, ChavesConfiguracao.MultaPct, "\"2\"");
        await ConfiguracaoAsync(banco, ChavesConfiguracao.PrimeiroVencimentoDias, "15");
        Assert.Equal(new ConfiguracaoCredito(45, true, true, 2.5m, 2m, 15, 0m, 0m), await consultas.ConfiguracaoAsync(Ct));

        // O número legado (a 0036 só reescreve a multa acima de 2) vale como o texto, igual à Central
        // (CatalogoRotulosConfiguracaoTests: "2%") e à nuvem; o texto que não é número cai no padrão.
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            (await db.Configuracoes.SingleAsync(c => c.Chave == ChavesConfiguracao.MultaPct, Ct)).Valor = "2";
            (await db.Configuracoes.SingleAsync(c => c.Chave == ChavesConfiguracao.JurosMesPct, Ct)).Valor = "\"dois\"";
            await db.SaveChangesAsync(Ct);
        }

        var numerica = await consultas.ConfiguracaoAsync(Ct);
        Assert.Equal((0m, 2m), (numerica.JurosMesPct, numerica.MultaPct));

        var cliente = await PessoaAsync(banco, limite: 100m);
        var agora = DateTimeOffset.UtcNow;
        var p1 = Guid.CreateVersion7();
        var p2 = Guid.CreateVersion7();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            ParcelaCreditoPessoaRegistro Parcela(Guid id, short numero, DateOnly vencimento, decimal saldo, DateOnly? inicio, decimal juros, decimal multa) => new()
            {
                Id = Guid.CreateVersion7(),
                PessoaId = cliente,
                ParcelaFinanceiraId = id,
                Documento = "V-1",
                Numero = numero,
                Vencimento = vencimento,
                Valor = 100m,
                Saldo = saldo,
                InicioJuros = inicio,
                JurosPagosPeriodo = juros,
                MultaPaga = multa,
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            };
            db.Set<ParcelaCreditoPessoaRegistro>().AddRange(
                Parcela(p2, 2, new DateOnly(2027, 2, 10), 100m, null, 0m, 0m),
                Parcela(p1, 1, new DateOnly(2027, 1, 10), 53.33m, new DateOnly(2027, 1, 20), 0.40m, 2m),
                Parcela(Guid.CreateVersion7(), 3, new DateOnly(2027, 3, 10), 0m, null, 0m, 0m));
            await db.SaveChangesAsync(Ct);
        }

        Assert.Equal(
            [
                new ParcelaRecebivel(p1, new DateOnly(2027, 1, 10), 53.33m, 1, new DateOnly(2027, 1, 20), 0.40m, 2m),
                new ParcelaRecebivel(p2, new DateOnly(2027, 2, 10), 100m, 2, null, 0m, 0m),
            ],
            await consultas.ParcelasEmAbertoAsync(cliente, Ct));
    }

    private static (decimal Vendas, decimal EmAberto) Par(EstimativaCredito e) => (e.VendasNaoRefletidas, e.EmAberto);

    private static (decimal Limite, OrigemLimiteCredito Origem) Limite(EstimativaCredito e) => (e.Limite, e.OrigemLimite);

    private static string Recebido(Guid pessoa, params (string Principal, string Juros, string Multa)[] parcelas) => new JsonObject
    {
        ["recebimentos_crediario"] = new JsonObject
        {
            ["pessoa_id"] = pessoa.ToString(),
            ["parcelas"] = new JsonArray([.. parcelas.Select(p => (JsonNode)new JsonObject
            {
                ["parcela_financeira_id"] = Guid.CreateVersion7().ToString(),
                ["valor_principal"] = p.Principal,
                ["juros"] = p.Juros,
                ["multa"] = p.Multa,
            })]),
        },
    }.ToJsonString();

    private static async Task<Guid> PessoaAsync(BancoTemporario banco, decimal? limite)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        var agora = DateTimeOffset.UtcNow;
        var id = Guid.CreateVersion7();
        db.Pessoas.Add(new PessoaRegistro
        {
            Id = id,
            Codigo = (int)Interlocked.Increment(ref _numero),
            Tipo = "PF",
            Nome = "CLIENTE DE TESTE",
            Ativa = true,
            CpfCnpj = "52998224725",
            LimiteCompras = limite,
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 1,
        });
        if (!await db.FormasPagamento.AnyAsync(f => f.Id == Caderneta, Ct))
        {
            db.FormasPagamento.AddRange(
                new FormaPagamentoRegistro
                {
                    Id = Caderneta,
                    Descricao = "CADERNETA",
                    TipoForma = TiposFormaCredito.Crediario,
                    MeioPagamentoFiscal = "05",
                    APrazo = true,
                    CriadoEm = agora,
                    AtualizadoEm = agora,
                    Versao = 1,
                },
                new FormaPagamentoRegistro { Id = Dinheiro, Descricao = "DINHEIRO", TipoForma = "dinheiro", MeioPagamentoFiscal = "01", CriadoEm = agora, AtualizadoEm = agora, Versao = 1 },
                new FormaPagamentoRegistro
                {
                    Id = FormaFuncionario,
                    Descricao = "FUNCIONARIO",
                    TipoForma = TiposFormaCredito.CreditoFuncionario,
                    MeioPagamentoFiscal = "05",
                    CreditoFuncionario = true,
                    CriadoEm = agora,
                    AtualizadoEm = agora,
                    Versao = 1,
                },
                new FormaPagamentoRegistro
                {
                    Id = Boleto,
                    Descricao = "BOLETO",
                    TipoForma = TiposFormaCredito.Boleto,
                    MeioPagamentoFiscal = "15",
                    EBoleto = true,
                    CriadoEm = agora,
                    AtualizadoEm = agora,
                    Versao = 1,
                });
        }

        await db.SaveChangesAsync(Ct);
        return id;
    }

    /// <summary>A linha do espelho <c>saldos_credito_pessoas</c> e o cursor do fluxo <c>pessoas</c>.</summary>
    private static async Task SaldoAsync(BancoTemporario banco, Guid pessoa, decimal saldoAberto, long versao, long cursor)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        var agora = DateTimeOffset.UtcNow;
        var linha = await db.Set<SaldoCreditoPessoaRegistro>().FirstOrDefaultAsync(s => s.PessoaId == pessoa, Ct);
        if (linha is null)
        {
            linha = new SaldoCreditoPessoaRegistro { Id = Guid.CreateVersion7(), PessoaId = pessoa, CriadoEm = agora, CalculadoEm = agora };
            db.Add(linha);
        }

        (linha.SaldoAberto, linha.Versao, linha.AtualizadoEm) = (saldoAberto, versao, agora);
        var estado = await db.EstadoSincronizacao.FirstOrDefaultAsync(e => e.Fluxo == "pessoas", Ct);
        if (estado is null)
        {
            estado = new EstadoSincronizacao { Fluxo = "pessoas" };
            db.EstadoSincronizacao.Add(estado);
        }

        estado.Cursor = cursor;
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>
    /// Uma venda deste caixa com os pagamentos (forma, valor, pessoa) e, quando concluída (finalizada ou cancelada depois
    /// de concluir), o <c>venda.finalizada</c> pendente no outbox.
    /// </summary>
    private static Task<(Guid Venda, Guid? Finalizacao)> VendaAsync(BancoTemporario banco, string status, params (Guid Forma, decimal Valor, Guid Pessoa)[] pagamentos) =>
        VendaAsync(banco, status, [.. pagamentos.Select(p => (p.Forma, p.Forma == Caderneta ? TiposFormaCredito.Crediario : "dinheiro", p.Valor, p.Pessoa))]);

    /// <summary>A venda com o <c>tipo_forma</c> gravado em cada pagamento (a forma pode não estar no espelho).</summary>
    private static async Task<(Guid Venda, Guid? Finalizacao)> VendaAsync(
        BancoTemporario banco, string status, params (Guid Forma, string TipoForma, decimal Valor, Guid Pessoa)[] pagamentos)
    {
        var agora = DateTimeOffset.UtcNow;
        var id = Guid.CreateVersion7();
        var concluida = status is StatusVenda.Finalizada or StatusVenda.Cancelada;
        Guid? finalizacao = concluida ? await EventoAsync(banco, "venda.finalizada", id, "{}") : null;
        await using var db = banco.Fabrica.CreateDbContext();
        var numero = Interlocked.Increment(ref _numero);
        db.Vendas.Add(new VendaRegistro
        {
            Id = id,
            Numero = numero,
            NumeroExibicao = $"L01-C02-{numero:000000}",
            LojaId = Guid.CreateVersion7(),
            CaixaId = Guid.CreateVersion7(),
            NumeroCaixa = 2,
            OperadorId = Guid.CreateVersion7(),
            IniciadaEm = agora,
            FinalizadaEm = concluida ? agora : null,
            CanceladaEm = status == StatusVenda.Cancelada ? agora : null,
            MotivoCancelamento = status == StatusVenda.Cancelada ? "Cliente desistiu da compra" : null,
            Status = status,
            EventoFinalizacaoId = finalizacao,
            Total = pagamentos.Sum(p => p.Valor),
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 1,
        });
        short sequencia = 0;
        foreach (var (forma, tipoForma, valor, pessoa) in pagamentos)
        {
            db.PagamentosVenda.Add(new PagamentoVendaRegistro
            {
                Id = Guid.CreateVersion7(),
                VendaId = id,
                Sequencia = ++sequencia,
                FormaPagamentoId = forma,
                DescricaoForma = "FORMA",
                MeioPagamentoFiscal = "05",
                TipoForma = tipoForma,
                Valor = valor,
                PessoaId = pessoa,
                Status = status == StatusVenda.Cancelada ? StatusPagamento.Estornado : StatusPagamento.Aprovado,
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
        }

        await db.SaveChangesAsync(Ct);
        return (id, finalizacao);
    }

    private static async Task<Guid> EventoAsync(BancoTemporario banco, string tipo, Guid agregado, string payload)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        var agora = DateTimeOffset.UtcNow;
        var evento = new EventoSaida
        {
            Id = Guid.CreateVersion7(),
            SequenciaTerminal = Interlocked.Increment(ref _sequencia),
            Tipo = tipo,
            VersaoSchema = 1,
            AgregadoTipo = tipo.StartsWith("venda", StringComparison.Ordinal) ? "venda" : "recebimento_crediario",
            AgregadoId = agregado,
            OcorridoEm = agora,
            CriadoEm = agora,
            Payload = payload,
            PayloadSha256 = new string('a', 64),
            Status = StatusEventoSaida.Pendente,
        };
        db.EventosSaida.Add(evento);
        await db.SaveChangesAsync(Ct);
        return evento.Id;
    }

    private static async Task ConfirmarAsync(BancoTemporario banco, Guid evento, long versaoNuvem, long versaoNuvemFim)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        var e = await db.EventosSaida.SingleAsync(x => x.Id == evento, Ct);
        (e.Status, e.VersaoNuvem, e.VersaoNuvemFim, e.Resultado) = (StatusEventoSaida.Confirmado, versaoNuvem, versaoNuvemFim, "{}");
        await db.SaveChangesAsync(Ct);
    }

    private static async Task ConfiguracaoAsync(BancoTemporario banco, string chave, string valor)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        var agora = DateTimeOffset.UtcNow;
        db.Configuracoes.Add(new ConfiguracaoRegistro { Id = Guid.CreateVersion7(), Chave = chave, Valor = valor, CriadoEm = agora, AtualizadoEm = agora, Versao = 1 });
        await db.SaveChangesAsync(Ct);
    }
}
