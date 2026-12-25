using System.Text.Json.Nodes;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// Comodato no banco local (PDV 10.12 [PDV-2]; F3-B40; MD 4.4.16 e 4.5): os cascos emprestados na tabela local
/// <c>cascos_emprestados_venda</c> (gravados no commit da venda, de volta na recuperação após queda) e o comodato estimado do
/// cliente: o espelho <c>saldos_vasilhame_pessoas</c> mais os empréstimos dos <c>venda.finalizada</c> v3 ainda não refletidos,
/// menos as baixas (<c>vasilhame.movimentado</c> v2) e os empréstimos das vendas canceladas.
/// </summary>
public class ComodatoDadosTests
{
    private static readonly ContextoVenda Contexto = new(Guid.CreateVersion7(), Guid.CreateVersion7(), 1, Guid.CreateVersion7(), 2, null);
    private static readonly Guid Operador = Guid.CreateVersion7();

    private static readonly ProdutoVenda Garrafa =
        new(Guid.CreateVersion7(), 601, null, "GARRAFA 600ML", "UN", 2.50m) { Tipo = TipoProduto.Vasilhame };

    private static readonly ProdutoVenda Cerveja =
        new ProdutoVenda(Guid.CreateVersion7(), 600, null, "CERV ORIGINAL 600ML RET", "UN", 9.90m) with { VasilhameProdutoId = Garrafa.Id, VasilhameQuantidade = 1 };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static long _sequencia;

    [Fact]
    public async Task Emprestimo_volta_na_recuperacao_e_o_desfeito_sai_da_tabela()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var agora = banco.Relogio.Agora;
        var cliente = Guid.CreateVersion7();
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(Ct), Contexto, Operador, agora);
        var item = venda.AdicionarItem(new ProdutoResolvido(Cerveja), 6m, "600", agora);
        venda.IdentificarCliente(null, null, cliente);
        venda.RegistrarCascosTrazidos(item.Sequencia, 4m, Garrafa, agora, emprestados: 2, saldoLiberadoAte: 9);
        await repo.SalvarEmAndamentoAsync(venda, ct: Ct);

        Assert.Equal(1L, banco.Escalar($"select count(*) from cascos_emprestados_venda where venda_id = '{venda.Id}'"));
        // Valor de referência em inteiro escalado (4 casas), como os demais preços do banco local.
        Assert.Equal(25000L, banco.Escalar($"select valor_referencia from cascos_emprestados_venda where venda_id = '{venda.Id}'"));
        var recuperada = (await repo.ObterVendaAtualAsync(Ct))!;
        recuperada.RegistrarProdutos(await repo.ObterSnapshotsAsync(recuperada.Id, Ct), null, agora);
        Assert.Equal(venda.CascosEmprestados, recuperada.CascosEmprestados);
        Assert.Equal((2, 9), (recuperada.TotalEmprestados, recuperada.ComodatoLiberadoAte));
        Assert.Equal(new SituacaoCascos(6m, 0m, 4m, 2m), recuperada.Cascos(item.Sequencia));
        Assert.Equal([new ResumoVasilhame(Garrafa.Id, 4m, 0m, 2m, cliente)], recuperada.ResumoVasilhames());

        // Respondido de novo sem empréstimo (os dois cobrados): a linha sai da tabela.
        recuperada.RegistrarCascosTrazidos(item.Sequencia, 4m, Garrafa, agora);
        await repo.SalvarEmAndamentoAsync(recuperada, ct: Ct);
        Assert.Equal(0L, banco.Escalar($"select count(*) from cascos_emprestados_venda where venda_id = '{venda.Id}'"));
    }

    [Fact]
    public async Task Estimado_soma_o_espelho_e_o_emprestimo_nao_refletido_e_tira_a_baixa_e_o_cancelamento()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasVendaLocal(banco.Fabrica);
        var cliente = Guid.CreateVersion7();
        var outro = Guid.CreateVersion7();
        var garrafao = Guid.CreateVersion7();
        await EspelhoAsync(banco, cliente, Garrafa.Id, 3m, versao: 1_000, cursor: 1_000);

        Assert.Equal(new Dictionary<Guid, int> { [Garrafa.Id] = 3 }, await consultas.ComodatoEstimadoAsync(cliente, Ct));
        Assert.Empty(await consultas.ComodatoEstimadoAsync(outro, Ct));

        // A venda v3 com 2 emprestados (pendente) soma; a de outro cliente e a v2 (sem empréstimo) não entram.
        var venda = Guid.CreateVersion7();
        var finalizada = await EventoAsync(banco, "venda.finalizada", 3, venda, Vasilhames((Garrafa.Id, 2, cliente), (garrafao, 1, cliente)));
        await EventoAsync(banco, "venda.finalizada", 3, Guid.CreateVersion7(), Vasilhames((Garrafa.Id, 5, outro)));
        await EventoAsync(banco, "venda.finalizada", 2, Guid.CreateVersion7(), Vasilhames((Garrafa.Id, 7, cliente)));
        Assert.Equal(new Dictionary<Guid, int> { [Garrafa.Id] = 5, [garrafao] = 1 }, await consultas.ComodatoEstimadoAsync(cliente, Ct));

        // Confirmada e ainda não refletida (cursor 1000 < fim 1150; linha 1000 ≤ 1100): continua somando.
        await ConfirmarAsync(banco, finalizada, 1_100, 1_150);
        Assert.Equal(5, (await consultas.ComodatoEstimadoAsync(cliente, Ct))[Garrafa.Id]);
        // Refletida pelo cursor (o espelho já trouxe os 5): não soma de novo.
        await EspelhoAsync(banco, cliente, Garrafa.Id, 5m, versao: 1_000, cursor: 1_200);
        Assert.Equal(new Dictionary<Guid, int> { [Garrafa.Id] = 5 }, await consultas.ComodatoEstimadoAsync(cliente, Ct));

        // A baixa de 4 pendente tira do saldo; a entrada comum (v1) e a baixa de outro cliente não.
        await EventoAsync(banco, "vasilhame.movimentado", 2, Guid.CreateVersion7(), Movimento(Garrafa.Id, 4m, "baixa_comodato", cliente));
        await EventoAsync(banco, "vasilhame.movimentado", 1, Guid.CreateVersion7(), Movimento(Garrafa.Id, 6m, "entrada", null));
        await EventoAsync(banco, "vasilhame.movimentado", 2, Guid.CreateVersion7(), Movimento(Garrafa.Id, 9m, "baixa_comodato", outro));
        Assert.Equal(1, (await consultas.ComodatoEstimadoAsync(cliente, Ct))[Garrafa.Id]);

        // A venda já refletida, cancelada e com o cancelamento pendente: o empréstimo dela sai do saldo (nunca negativo).
        await EventoAsync(banco, "venda.cancelada", 1, venda, "{}");
        Assert.Empty(await consultas.ComodatoEstimadoAsync(cliente, Ct));

        // Um cancelamento descartado não conta: o empréstimo continua refletido.
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            (await db.EventosSaida.SingleAsync(e => e.Tipo == "venda.cancelada", Ct)).Resultado = """{"descartado":true}""";
            await db.SaveChangesAsync(Ct);
        }

        Assert.Equal(1, (await consultas.ComodatoEstimadoAsync(cliente, Ct))[Garrafa.Id]);
    }

    [Fact]
    public async Task Venda_cancelada_antes_de_refletir_nao_empresta()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasVendaLocal(banco.Fabrica);
        var cliente = Guid.CreateVersion7();
        var venda = Guid.CreateVersion7();
        await EventoAsync(banco, "venda.finalizada", 3, venda, Vasilhames((Garrafa.Id, 2, cliente)));
        Assert.Equal(2, (await consultas.ComodatoEstimadoAsync(cliente, Ct))[Garrafa.Id]);

        await EventoAsync(banco, "venda.cancelada", 1, venda, "{}");
        Assert.Empty(await consultas.ComodatoEstimadoAsync(cliente, Ct));
    }

    [Fact]
    public async Task Cadastro_rapido_incorporado_e_pessoa_fundida_somam_no_id_definitivo()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasVendaLocal(banco.Fabrica);
        var local = Guid.CreateVersion7();
        var definitiva = Guid.CreateVersion7();
        var fundida = Guid.CreateVersion7();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var agora = DateTimeOffset.UtcNow;
            db.PessoasLocais.Add(new PessoaLocalRegistro
            {
                Id = local,
                Tipo = "PF",
                Nome = "CLIENTE DE TESTE",
                CpfCnpj = "52998224725",
                CriadoEm = agora,
                CriadoPorId = Operador,
                Status = StatusPessoaLocal.Incorporada,
                PessoaIdFinal = definitiva,
            });
            db.Set<PessoaAliasRegistro>().Add(new PessoaAliasRegistro
            {
                Id = Guid.CreateVersion7(),
                AliasId = fundida,
                PessoaId = definitiva,
                Motivo = "mesclada_cpf",
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
            await db.SaveChangesAsync(Ct);
        }

        await EspelhoAsync(banco, definitiva, Garrafa.Id, 1m, versao: 1_000, cursor: 1_000);
        // A venda que emprestou ao cadastro rápido (ainda pendente) e a que emprestou à pessoa fundida na nuvem.
        await EventoAsync(banco, "venda.finalizada", 3, Guid.CreateVersion7(), Vasilhames((Garrafa.Id, 2, local)));
        await EventoAsync(banco, "venda.finalizada", 3, Guid.CreateVersion7(), Vasilhames((Garrafa.Id, 3, fundida)));

        foreach (var id in new[] { local, definitiva, fundida })
        {
            Assert.Equal(6, (await consultas.ComodatoEstimadoAsync(id, Ct))[Garrafa.Id]);
        }
    }

    [Fact]
    public async Task Refletidos_ficam_fora_da_leitura_e_o_payload_do_pdv_com_inteiros_conta()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasVendaLocal(banco.Fabrica);
        var cliente = Guid.CreateVersion7();
        await EspelhoAsync(banco, cliente, Garrafa.Id, 4m, versao: 1_000, cursor: 2_000);

        // O pré-filtro do SQL: o evento confirmado com versao_nuvem_fim até o cursor já está refletido e nem é lido (um
        // payload que não é JSON quebraria a leitura); a eventos_saida não é purgada e, depois da R4, toda venda é v3.
        var refletida = await EventoAsync(banco, "venda.finalizada", 3, Guid.CreateVersion7(), "{\"emprestados\":9 não é JSON");
        await ConfirmarAsync(banco, refletida, 1_500, 1_600);
        var baixaRefletida = await EventoAsync(banco, "vasilhame.movimentado", 2, Guid.CreateVersion7(), "\"baixa_comodato\" não é JSON");
        await ConfirmarAsync(banco, baixaRefletida, 1_700, 1_800);
        Assert.Equal(new Dictionary<Guid, int> { [Garrafa.Id] = 4 }, await consultas.ComodatoEstimadoAsync(cliente, Ct));

        // O payload como o PDV grava (JCS, inteiros): a venda sem empréstimo fica fora; a com 2 emprestados soma.
        string Payload(int emprestados) => new JsonObject
        {
            ["vasilhames"] = new JsonArray(new JsonObject
            {
                ["devolvidos"] = 4,
                ["emprestados"] = emprestados,
                ["pessoa_id"] = emprestados > 0 ? cliente.ToString() : null,
                ["produto_vasilhame_id"] = Garrafa.Id.ToString(),
                ["vendidos"] = 0,
            }),
        }.ToJsonString();
        await EventoAsync(banco, "venda.finalizada", 3, Guid.CreateVersion7(), Payload(0));
        await EventoAsync(banco, "venda.finalizada", 3, Guid.CreateVersion7(), Payload(2));
        Assert.Equal(6, (await consultas.ComodatoEstimadoAsync(cliente, Ct))[Garrafa.Id]);
    }

    private static string Vasilhames(params (Guid Casco, int Emprestados, Guid Pessoa)[] linhas) => new JsonObject
    {
        ["vasilhames"] = new JsonArray([.. linhas.Select(l => (JsonNode)new JsonObject
        {
            ["produto_vasilhame_id"] = l.Casco.ToString(),
            ["devolvidos"] = "0.000",
            ["vendidos"] = "0.000",
            ["emprestados"] = $"{l.Emprestados}.000",
            ["pessoa_id"] = l.Pessoa.ToString(),
        })]),
    }.ToJsonString();

    private static string Movimento(Guid casco, decimal quantidade, string destino, Guid? pessoa) => new JsonObject
    {
        ["movimentos_vasilhame"] = new JsonObject
        {
            ["produto_vasilhame_id"] = casco.ToString(),
            ["quantidade"] = quantidade.ToString("0.000", System.Globalization.CultureInfo.InvariantCulture),
            ["destino"] = destino,
            ["pessoa_id"] = pessoa?.ToString(),
        },
    }.ToJsonString();

    private static async Task<Guid> EventoAsync(BancoTemporario banco, string tipo, int versao, Guid agregado, string payload)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        var agora = DateTimeOffset.UtcNow;
        var evento = new EventoSaida
        {
            Id = Guid.CreateVersion7(),
            SequenciaTerminal = Interlocked.Increment(ref _sequencia),
            Tipo = tipo,
            VersaoSchema = versao,
            AgregadoTipo = tipo.StartsWith("venda", StringComparison.Ordinal) ? "venda" : "movimento_vasilhame",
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

    /// <summary>A linha do espelho <c>saldos_vasilhame_pessoas</c> e o cursor do fluxo <c>pessoas</c>.</summary>
    private static async Task EspelhoAsync(BancoTemporario banco, Guid pessoa, Guid casco, decimal quantidade, long versao, long cursor)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        var agora = DateTimeOffset.UtcNow;
        var linha = await db.Set<SaldoVasilhamePessoaRegistro>().FirstOrDefaultAsync(s => s.PessoaId == pessoa && s.ProdutoVasilhameId == casco, Ct);
        if (linha is null)
        {
            linha = new SaldoVasilhamePessoaRegistro { Id = Guid.CreateVersion7(), PessoaId = pessoa, ProdutoVasilhameId = casco, CriadoEm = agora };
            db.Add(linha);
        }

        (linha.Quantidade, linha.Versao, linha.AtualizadoEm) = (quantidade, versao, agora);
        var estado = await db.EstadoSincronizacao.FirstOrDefaultAsync(e => e.Fluxo == "pessoas", Ct);
        if (estado is null)
        {
            estado = new EstadoSincronizacao { Fluxo = "pessoas" };
            db.EstadoSincronizacao.Add(estado);
        }

        estado.Cursor = cursor;
        await db.SaveChangesAsync(Ct);
    }
}
