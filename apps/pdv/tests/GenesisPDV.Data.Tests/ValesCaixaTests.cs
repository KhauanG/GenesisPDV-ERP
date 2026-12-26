using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vales;
using GenesisPDV.Data.Convencoes;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Manutencao;
using GenesisPDV.Data.Repositorios;
using Microsoft.Data.Sqlite;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// O vale no caixa (F3-B46; MD 4.5; README do PDV › decisão 132): o saldo estimado nos quatro estados do evento que leva o
/// movimento (pendente, confirmado e ainda não puxado, rejeitado, descartado), o pagamento da venda aberta descontado, a
/// purga que não apaga o vale com movimento não refletido nem com linha adiada, a linha adiada já liberada como base do
/// estimado antes da próxima página do pull, as tentativas da conferência (D227), que resistem a uma nova instância do
/// repositório (a reabertura do app), e as reservas em uso do heartbeat.
/// </summary>
public class ValesCaixaTests
{
    private static readonly DateTimeOffset Agora = new(2026, 12, 26, 15, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("pendente", null, 30.00)]
    [InlineData("enviando", null, 30.00)]
    [InlineData("erro_temporario", null, 30.00)]
    // Confirmado, mas a linha do vale ainda não voltou pelo pull (versão 10 < 12): o movimento ainda conta.
    [InlineData("confirmado", null, 30.00)]
    // Rejeitado continua descontando (o ERP ainda pode reprocessar); descartado no ERP deixa de descontar.
    [InlineData("rejeitado", "{\"codigo\":\"X\"}", 30.00)]
    [InlineData("rejeitado", "{\"descartado\":true}", 50.00)]
    public async Task Saldo_estimado_conta_o_movimento_ate_ser_refletido(string status, string? resultado, double esperado)
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        using var conexao = banco.AbrirConexao();
        var vale = Vale(conexao, saldoCentavos: 5000, versao: 10);
        var evento = Evento(conexao, status, versaoNuvem: 12, resultado);
        Movimento(conexao, vale, -2000, evento);

        var repositorio = new RepositorioVales(banco.Fabrica, new RelogioFixo(Agora));
        Assert.Equal((decimal)esperado, await repositorio.SaldoEstimadoAsync(Guid.Parse(vale), Ct));
    }

    [Fact]
    public async Task Confirmado_e_refletido_pela_versao_da_linha_nao_desconta_duas_vezes()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        using var conexao = banco.AbrirConexao();
        // A linha do vale já voltou com a utilização (saldo 30,00 na versão 13 > 12 do evento).
        var vale = Vale(conexao, saldoCentavos: 3000, versao: 13);
        Movimento(conexao, vale, -2000, Evento(conexao, "confirmado", versaoNuvem: 12, null));

        var repositorio = new RepositorioVales(banco.Fabrica, new RelogioFixo(Agora));
        Assert.Equal(30m, await repositorio.SaldoEstimadoAsync(Guid.Parse(vale), Ct));
        var lido = await repositorio.PorCodigoAsync(Codigo(conexao, vale), Ct);
        Assert.NotNull(lido);
        Assert.Equal((30m, false), (lido.Saldo, lido.Online));
    }

    [Fact]
    public async Task Linha_adiada_liberada_e_a_base_do_estimado_antes_da_proxima_pagina_do_pull()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        using var conexao = banco.AbrirConexao();
        // Vale de 100,00; o caixa pagou 30,00 com ele (evento com versão 12–14). O pull adiou a linha com o saldo 70,00
        // (versão 13) e o cursor de `pessoas` passou do fim do evento (20 ≥ 14).
        var vale = Vale(conexao, saldoCentavos: 10000, versao: 10);
        var evento = Evento(conexao, "erro_temporario", versaoNuvem: 12, null);
        Movimento(conexao, vale, -3000, evento);
        Executar(conexao, "insert into estado_sincronizacao (fluxo, cursor, carga_inicial_concluida, linhas_recebidas, ressincronizar) "
            + "values ('pessoas', 20, 1, 0, 0) on conflict (fluxo) do update set cursor = 20");
        Executar(conexao, "insert into alteracoes_adiadas (tabela, registro_id, versao, linha, criado_em) values "
            + $"('vales', '{vale}', 13, '{{\"saldo\":\"70.00\",\"status\":\"ativo\",\"validade\":\"2027-03-31\"}}', '{Data(Agora)}')");
        var repositorio = new RepositorioVales(banco.Fabrica, new RelogioFixo(Agora));

        // O evento ainda a subir: a base é o espelho (a adiada já tem o movimento, que ainda conta).
        Assert.Equal(70m, await repositorio.SaldoEstimadoAsync(Guid.Parse(vale), Ct));

        // A repetição do push confirmou o evento antes da próxima página do pull: o cursor já o dá por refletido e o
        // espelho ainda tem os 100,00. A base passa a ser a adiada; sem ela, o estimado voltaria a 100,00.
        Executar(conexao, $"update eventos_saida set status = 'confirmado' where id = '{evento}'");
        Assert.Equal(70m, await repositorio.SaldoEstimadoAsync(Guid.Parse(vale), Ct));
        var lido = await repositorio.PorCodigoAsync(Codigo(conexao, vale), Ct);
        Assert.Equal((70m, new DateOnly(2027, 3, 31)), (lido!.Saldo, lido.Validade));

        // O vale gasto por inteiro na adiada: o status dela vale para a leitura (a mensagem "já foi usado por inteiro").
        Executar(conexao, "update alteracoes_adiadas set versao = 15, linha = '{\"saldo\":\"0.00\",\"status\":\"utilizado\"}'");
        lido = await repositorio.PorIdAsync(Guid.Parse(vale), Ct);
        Assert.Equal((0m, StatusVale.Utilizado, new DateOnly(2027, 1, 31)), (lido!.Saldo, lido.Status, lido.Validade));

        // A adiada mais velha que o espelho não muda nada (o espelho já é o mais novo e o cursor dá o movimento por refletido).
        Executar(conexao, "update alteracoes_adiadas set versao = 9");
        Assert.Equal(100m, await repositorio.SaldoEstimadoAsync(Guid.Parse(vale), Ct));
    }

    [Fact]
    public void Refletido_pela_versao_da_linha_ou_pelo_cursor_do_fluxo_pessoas()
    {
        Assert.False(RepositorioVales.Refletido("pendente", null, null, 99, 99));
        Assert.False(RepositorioVales.Refletido("confirmado", 12, 14, 12, 13));
        Assert.True(RepositorioVales.Refletido("confirmado", 12, 14, 13, 0));
        Assert.True(RepositorioVales.Refletido("confirmado", 12, 14, 10, 14));
        Assert.False(RepositorioVales.Refletido("rejeitado", 12, 14, 13, 14));
    }

    [Fact]
    public async Task Pagamento_em_vale_da_venda_aberta_sai_do_disponivel_e_o_vale_desconhecido_e_nulo()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        using var conexao = banco.AbrirConexao();
        var vale = Vale(conexao, saldoCentavos: 5000, versao: 10);
        var pagamento = VendaEmAndamentoCom(conexao, vale, 1000);

        var repositorio = new RepositorioVales(banco.Fabrica, new RelogioFixo(Agora));
        Assert.Equal(40m, await repositorio.SaldoEstimadoAsync(Guid.Parse(vale), Ct));
        // O pagamento da venda aberta vai no `reservas_vale_em_uso` do heartbeat (a nuvem estende a reserva dele).
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            Assert.Equal([pagamento], await RepositorioVales.ReservasEmUsoAsync(db, 50, Ct));
        }

        Assert.Null(await repositorio.SaldoEstimadoAsync(Guid.CreateVersion7(), Ct));
        Assert.Null(await repositorio.PorCodigoAsync(CodigoVale.MontarVale(9, 9, 9), Ct));
    }

    [Fact]
    public async Task Venda_finalizada_com_o_evento_a_subir_estende_a_reserva_e_a_confirmada_ou_estornada_nao()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        using var conexao = banco.AbrirConexao();
        var vale = Vale(conexao, saldoCentavos: 5000, versao: 10);
        // Finalizada sem internet: o venda.finalizada ainda a subir (pendente, enviando, erro_temporario) segura a reserva.
        var aSubir = new List<Guid>();
        foreach (var status in new[] { "pendente", "enviando", "erro_temporario" })
        {
            aSubir.Add(VendaEmAndamentoCom(conexao, vale, 100, statusVenda: "finalizada", eventoFinalizacao: Evento(conexao, status, null, null)));
        }

        // Confirmado ou rejeitado já não pede a reserva; o pagamento estornado e a finalizada sem evento também não.
        VendaEmAndamentoCom(conexao, vale, 100, statusVenda: "finalizada", eventoFinalizacao: Evento(conexao, "confirmado", 12, null));
        VendaEmAndamentoCom(conexao, vale, 100, statusVenda: "finalizada", eventoFinalizacao: Evento(conexao, "rejeitado", null, "{\"codigo\":\"X\"}"));
        VendaEmAndamentoCom(conexao, vale, 100, statusPagamento: "estornado");
        VendaEmAndamentoCom(conexao, vale, 100, statusVenda: "finalizada");

        await using var db = banco.Fabrica.CreateDbContext();
        var reservas = await RepositorioVales.ReservasEmUsoAsync(db, 50, Ct);
        Assert.Equal(aSubir.Order(), reservas.Order());
        // O teto do heartbeat (o mais antigo primeiro).
        Assert.Equal(2, (await RepositorioVales.ReservasEmUsoAsync(db, 2, Ct)).Count);
    }

    [Fact]
    public async Task Purga_nao_apaga_o_vale_com_movimento_nao_refletido_nem_com_linha_adiada()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        using var conexao = banco.AbrirConexao();
        // Todos fora da janela (zerados há 120 dias): só saem o do movimento já refletido e o do evento descartado no ERP.
        var pendente = Vale(conexao, saldoCentavos: 0, versao: 10, status: "utilizado", mudouHaDias: 120);
        var refletido = Vale(conexao, saldoCentavos: 0, versao: 13, status: "utilizado", mudouHaDias: 120);
        var adiado = Vale(conexao, saldoCentavos: 0, versao: 10, status: "utilizado", mudouHaDias: 120);
        // Confirmado, mas a linha (versão 10) ainda sem a versão dele (12) e o cursor de `pessoas` (0) antes do fim (14).
        var naoRefletido = Vale(conexao, saldoCentavos: 0, versao: 10, status: "utilizado", mudouHaDias: 120);
        var rejeitado = Vale(conexao, saldoCentavos: 0, versao: 10, status: "utilizado", mudouHaDias: 120);
        var descartado = Vale(conexao, saldoCentavos: 0, versao: 10, status: "utilizado", mudouHaDias: 120);
        Movimento(conexao, pendente, -2000, Evento(conexao, "pendente", null, null));
        Movimento(conexao, refletido, -2000, Evento(conexao, "confirmado", versaoNuvem: 12, null));
        Movimento(conexao, naoRefletido, -2000, Evento(conexao, "confirmado", versaoNuvem: 12, null));
        Movimento(conexao, rejeitado, -2000, Evento(conexao, "rejeitado", null, "{\"codigo\":\"X\"}"));
        Movimento(conexao, descartado, -2000, Evento(conexao, "rejeitado", null, "{\"descartado\":true}"));
        Executar(conexao, $"insert into alteracoes_adiadas (tabela, registro_id, versao, linha, criado_em) values ('vales', '{adiado}', 20, '{{}}', '{Data(Agora)}')");

        var saidas = await PurgaJanelas.PurgarValesAsync(conexao, null, Agora, Ct);

        Assert.Equal(2, saidas);
        var restantes = Ids(conexao);
        Assert.Equal(new[] { pendente, adiado, naoRefletido, rejeitado }.Order(), restantes.Order());
        Assert.DoesNotContain(refletido, restantes);
        Assert.DoesNotContain(descartado, restantes);
    }

    [Fact]
    public async Task Recarga_do_fluxo_parado_guarda_o_vale_com_movimento_nao_refletido_e_com_linha_adiada()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        using var conexao = banco.AbrirConexao();
        var comMovimento = Vale(conexao, saldoCentavos: 3000, versao: 10);
        var adiado = Vale(conexao, saldoCentavos: 5000, versao: 10);
        var livre = Vale(conexao, saldoCentavos: 5000, versao: 10);
        Movimento(conexao, comMovimento, -2000, Evento(conexao, "pendente", null, null));
        Executar(conexao, $"insert into alteracoes_adiadas (tabela, registro_id, versao, linha, criado_em) values ('vales', '{adiado}', 20, '{{}}', '{Data(Agora)}')");

        Assert.Equal(1, await PurgaJanelas.DescartarCopiaAsync(conexao, null, "vales", Ct));
        Assert.Equal(new[] { comMovimento, adiado }.Order(), Ids(conexao).Order());
        Assert.DoesNotContain(livre, Ids(conexao));
    }

    [Fact]
    public async Task Quinto_erro_bloqueia_e_o_bloqueio_resiste_a_reabertura_ate_a_liberacao()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var relogio = new RelogioFixo(Agora);
        var valeId = Guid.CreateVersion7();
        var repositorio = new RepositorioVales(banco.Fabrica, relogio);
        for (var i = 0; i < RegrasVale.ErrosParaBloquear - 1; i++)
        {
            Assert.False((await repositorio.RegistrarErroAsync(valeId, Ct)).Bloqueou);
        }

        var (tentativas, bloqueou) = await repositorio.RegistrarErroAsync(valeId, Ct);
        Assert.True(bloqueou);
        Assert.Equal(Agora + RegrasVale.DuracaoBloqueio, tentativas.BloqueadoAte);

        // Uma instância nova (o app reaberto) lê o bloqueio da tabela; o acerto não o tira, só a liberação.
        var reaberto = new RepositorioVales(banco.Fabrica, relogio);
        Assert.True(RegrasVale.Bloqueado((await reaberto.TentativasAsync(valeId, Ct)).BloqueadoAte, Agora));
        await reaberto.ZerarAsync(valeId, ct: Ct);
        Assert.True(RegrasVale.Bloqueado((await reaberto.TentativasAsync(valeId, Ct)).BloqueadoAte, Agora));
        await reaberto.ZerarAsync(valeId, liberarBloqueio: true, Ct);
        Assert.Equal(TentativasVale.Nenhuma, await reaberto.TentativasAsync(valeId, Ct));
    }

    private static int _numero;

    private static string Vale(SqliteConnection conexao, long saldoCentavos, long versao, string status = "ativo", int mudouHaDias = 1)
    {
        var id = Guid.CreateVersion7().ToString("D");
        var codigo = CodigoVale.MontarVale(1, 1, Interlocked.Increment(ref _numero));
        var mudou = Data(Agora.AddDays(-mudouHaDias));
        Executar(conexao, "insert into vales (id, codigo, tipo, loja_emissao_id, valor_original, saldo, validade, status, origem_tipo, "
            + "emitido_em, emitido_por_id, criado_em, atualizado_em, versao, criado_localmente) values "
            + $"('{id}', '{codigo}', 'vale_troca', '{Guid.NewGuid():D}', 5000, {saldoCentavos}, '2027-01-31', '{status}', "
            + $"'manual', '{mudou}', '{Guid.NewGuid():D}', '{mudou}', '{mudou}', {versao}, 0)");
        return id;
    }

    private static string Codigo(SqliteConnection conexao, string valeId)
    {
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = $"select codigo from vales where id = '{valeId}'";
        return (string)cmd.ExecuteScalar()!;
    }

    private static string Evento(SqliteConnection conexao, string status, long? versaoNuvem, string? resultado)
    {
        var id = Guid.CreateVersion7().ToString("D");
        var data = Data(Agora);
        Executar(conexao, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, "
            + "criado_em, payload, payload_sha256, status, tentativas, dependencias, versao_nuvem, versao_nuvem_fim, resultado) values "
            + $"('{id}', {Interlocked.Increment(ref _numero)}, 'venda.finalizada', 3, 'venda', '{Guid.NewGuid():D}', '{data}', '{data}', "
            + $"'{{}}', '{new string('0', 64)}', '{status}', 0, '[]', {(versaoNuvem?.ToString(System.Globalization.CultureInfo.InvariantCulture) ?? "null")}, "
            + $"{(versaoNuvem is { } v ? (v + 2).ToString(System.Globalization.CultureInfo.InvariantCulture) : "null")}, "
            + $"{(resultado is null ? "null" : $"'{resultado}'")})");
        return id;
    }

    private static void Movimento(SqliteConnection conexao, string valeId, long valorCentavos, string eventoId)
    {
        var data = Data(Agora);
        Executar(conexao, "insert into movimentos_vale (id, vale_id, tipo, valor, ocorrido_em, evento_id, criado_em, atualizado_em, versao) values "
            + $"('{Guid.CreateVersion7():D}', '{valeId}', '{TipoMovimentoVale.Utilizacao}', {valorCentavos}, '{data}', '{eventoId}', '{data}', '{data}', 0)");
    }

    /// <summary>Venda com um pagamento no vale (as FKs locais desligadas: só o vínculo importa aqui); padrão: em pagamento.</summary>
    private static Guid VendaEmAndamentoCom(
        SqliteConnection conexao, string valeId, long valorCentavos, string statusVenda = "em_pagamento", string? eventoFinalizacao = null,
        string statusPagamento = "aprovado")
    {
        var venda = Guid.CreateVersion7().ToString("D");
        var pagamento = Guid.CreateVersion7();
        var data = Data(Agora);
        Executar(conexao, "PRAGMA foreign_keys = OFF");
        Executar(conexao, """
            insert into vendas (id, acrescimo_total, atualizado_em, caixa_id, canal, criado_em, desconto_itens, desconto_total, devolucao,
                iniciada_em, loja_id, modo, numero, numero_caixa, numero_exibicao, operador_id, qtd_itens, relogio_confiavel,
                sessao_caixa_id, status, status_fiscal, subtotal_bruto, taxa_entrega, taxa_servico, terminal_id, tipo, tipo_preco,
                total, troco, valor_frete, versao, dia_operacional, evento_finalizacao_id, finalizada_em)
            """ + $"values ('{venda}', 0, '{data}', '{Guid.NewGuid():D}', 'pdv', '{data}', 0, 0, 'nenhuma', '{data}', '{Guid.NewGuid():D}', "
            + $"'balcao', 1, 1, 'L01-C01-000001', '{Guid.NewGuid():D}', 1, 1, '{Guid.NewGuid():D}', '{statusVenda}', 'nao_aplicavel', 5000, 0, 0, "
            + $"'{Guid.NewGuid():D}', 'pdv', 'varejo', 5000, 0, 0, 0, '2026-12-26', {(eventoFinalizacao is null ? "null" : $"'{eventoFinalizacao}'")}, "
            + $"{(statusVenda == "finalizada" ? $"'{data}'" : "null")})");
        Executar(conexao, """
            insert into pagamentos_venda (id, atualizado_em, criado_em, descricao_forma, forma_pagamento_id, indicador_pagamento, lanca_quitada,
                meio_pagamento_fiscal, parcelas, sequencia, status, taxa_pct, tipo_forma, troco, valor, valor_taxa_servico, venda_id, versao, vale_id)
            """ + $"values ('{pagamento:D}', '{data}', '{data}', 'Vale-troca', '{Guid.NewGuid():D}', 0, 1, '99', 1, 1, '{statusPagamento}', 0, "
            + $"'vale', 0, {valorCentavos}, 0, '{venda}', 0, '{valeId}')");
        Executar(conexao, "PRAGMA foreign_keys = ON");
        return pagamento;
    }

    private static List<string> Ids(SqliteConnection conexao)
    {
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = "select id from vales";
        using var leitor = cmd.ExecuteReader();
        var ids = new List<string>();
        while (leitor.Read())
        {
            ids.Add(leitor.GetString(0));
        }

        return ids;
    }

    private static string Data(DateTimeOffset quando) => DataHoraUtcTexto.Formatar(quando);

    private static void Executar(SqliteConnection conexao, string sql)
    {
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    private sealed class RelogioFixo(DateTimeOffset agora) : IRelogio
    {
        public DateTimeOffset Agora => agora;
    }
}
