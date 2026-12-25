using System.Text.Json.Nodes;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Outbox;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Eventos;
using GenesisPDV.Sync.Push;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// Fase 1C (bloco C9): o <see cref="GravadorOutbox"/> contra a <see cref="ApiFalsa"/>. O evento de caixa e o de venda
/// sobem com o envelope completo da SYNC 7.3 (payload igual à fixture, operador, sessão e estoque no contexto,
/// dependências da 8.5, hora corrigida e monotônica da 12.3), e o tipo que a nuvem não anunciou em <c>versoes_schema</c>
/// não é gravado (T13): a abertura do caixa é recusada, e nada fica no banco.
/// </summary>
public sealed class GravadorOutboxTests
{
    private static readonly Guid Estoque = Guid.Parse("01a18753-5750-717c-87a0-ca6e0822e8f3");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Terminal ativado, com o handshake feito (versões anunciadas gravadas) e o espelho da loja com o estoque.</summary>
    private static async Task<AmbienteSync> ProntoAsync(Action<ApiFalsa>? ajustar = null)
    {
        var amb = await AmbienteSync.CriarAsync();
        ajustar?.Invoke(amb.Api);
        Assert.True((await amb.AtivarAsync()).Ativado);
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            db.Lojas.Add(new LojaRegistro { Id = ApiFalsa.LojaId, Codigo = 1, Nome = "Loja 1 - Ice Beer Hermes", EstoqueId = Estoque, Versao = 1 });
            await db.SaveChangesAsync(Ct);
        }

        using var ciclo = amb.CriarCiclo();
        Assert.Equal(Cliente.DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        return amb;
    }

    private static RepositorioCaixa Caixa(AmbienteSync amb, IRelogioOutbox? relogio = null) =>
        new(amb.Fabrica, amb.Relogio, new GravadorOutbox(relogio ?? amb.RelogioSync, amb.Maquina.VersaoApp));

    private static async Task<EventoSaida> EventoAsync(AmbienteSync amb, Guid id)
    {
        await using var db = amb.Fabrica.CreateDbContext();
        return await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Id == id, Ct);
    }

    [Fact]
    public async Task Caixa_aberto_e_sangria_sobem_com_o_envelope_da_fixture_e_a_dependencia_da_sessao()
    {
        using var amb = await ProntoAsync();
        var caixa = Caixa(amb);
        Assert.True(await caixa.TipoAceitoAsync("caixa.aberto", ct: Ct));
        var aberto = FabricaEventosCaixa.CaixaAberto(CaixaDaFixture.SessaoAberta(), CaixaDaFixture.Abertura(), CaixaDaFixture.CedulasAbertura, Guid.CreateVersion7());
        Assert.Equal(1, await caixa.AbrirAsync(CaixaDaFixture.SessaoAberta(), CaixaDaFixture.Abertura(), aberto, Ct));
        var sangria = FabricaEventosCaixa.CaixaSangria(CaixaDaFixture.SangriaDoDia(), 1284.50m, CaixaDaFixture.CedulasSangria, Guid.CreateVersion7());
        Assert.Equal(2, await caixa.RegistrarMovimentoAsync(CaixaDaFixture.SangriaDoDia(), sangria, Ct));

        var linha = await EventoAsync(amb, aberto.Id);
        var identidade = (await amb.Terminal.ObterIdentidadeAsync(Ct))!;
        var envelope = OutboxSync.Envelope(linha, identidade, amb.Maquina.VersaoApp);
        Assert.Equal(("caixa.aberto", "sessao_caixa", CaixaDaFixture.Sessao, 1L), (envelope.Tipo, envelope.AgregadoTipo, envelope.AgregadoId, envelope.Sequencia));
        Assert.Equal((Guid?)CaixaDaFixture.Maria, envelope.UsuarioId);
        Assert.Empty(envelope.Dependencias);
        // Contexto do momento do fato (7.3): a sessão aberta e o estoque vigente no espelho da loja.
        Assert.Equal((ApiFalsa.LojaId, ApiFalsa.CaixaId, 2, (Guid?)Estoque, (Guid?)CaixaDaFixture.Sessao, "1.4.2"), (
            envelope.Contexto.LojaId, envelope.Contexto.CaixaId, envelope.Contexto.NumeroCaixa!.Value, envelope.Contexto.EstoqueId,
            envelope.Contexto.SessaoCaixaId, envelope.Contexto.VersaoApp));
        // Hora do envelope = a do payload (aberta_em), sem evento anterior; o local é o do SO no momento da gravação.
        Assert.Equal("2026-10-29T11:01:15.000Z", envelope.OcorridoEm);
        Assert.Equal(Protocolo.FormatoProtocolo.DataHora(amb.Relogio.Agora), envelope.OcorridoEmLocal);
        Assert.Equal((amb.RelogioSync.Confiavel, (bool?)null), (envelope.RelogioConfiavel!.Value, envelope.RelogioRegrediu));
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(Fixtures.Sync("caixa.aberto.payload.json")), JsonNode.Parse(envelope.Payload.GetRawText())));

        var envelopeSangria = OutboxSync.Envelope(await EventoAsync(amb, sangria.Id), identidade, amb.Maquina.VersaoApp);
        Assert.Equal(new[] { new Protocolo.DependenciaEvento("sessao_caixa", CaixaDaFixture.Sessao) }, envelopeSangria.Dependencias);

        // Pelo push: a "nuvem" recebe as dependências e o payload da fixture como estão.
        Assert.Equal(DesfechoPush.Enviado, (await amb.Envio.EnviarAsync(Ct)).Desfecho);
        var recebido = amb.Api.EventosRecebidos[sangria.Id];
        Assert.Equal("""[{"agregado_tipo":"sessao_caixa","agregado_id":"01a18755-98a1-7472-96da-1dac72ff5d2a"}]""", recebido["dependencias"]!.ToJsonString());
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(Fixtures.Sync("caixa.sangria.payload.json")), recebido["payload"]));
        Assert.Equal(CaixaDaFixture.Sessao.ToString(), recebido["contexto"]!["sessao_caixa_id"]!.GetValue<string>());
    }

    [Fact]
    public async Task Cadastro_rapido_sobe_e_o_resultado_marca_a_linha_incorporada_com_a_pessoa_final()
    {
        // F3-B38 (SYNC 9.18): a nuvem que anuncia o pessoa.criada_no_caixa junta o cadastro com a pessoa do mesmo CPF e
        // devolve o pessoa_id_final; o resultado do push marca a linha local, e a venda do cliente continua com o id local.
        var definitiva = Guid.CreateVersion7();
        using var amb = await ProntoAsync(api =>
        {
            api.VersoesSchema["pessoa.criada_no_caixa"] = [1];
            api.ResultadoPorTipo["pessoa.criada_no_caixa"] = _ => new JsonObject
            {
                ["pessoa_id_final"] = definitiva.ToString("D"),
                ["mesclada"] = true,
                ["codigo"] = 7,
                ["motivo"] = "mesclada_cpf",
                ["higienizados"] = new JsonArray(),
                ["ja_existia"] = false,
            };
        });
        var pessoa = new PessoaLocalRegistro
        {
            Id = Guid.CreateVersion7(),
            Tipo = "PF",
            Nome = "MARIA SOUZA",
            CpfCnpj = "11144477735",
            CriadoEm = amb.Relogio.Agora,
            CriadoPorId = CaixaDaFixture.Maria,
        };
        var repo = new RepositorioPessoasLocais(amb.Fabrica, amb.Relogio, new GravadorOutbox(amb.RelogioSync, amb.Maquina.VersaoApp));
        var evento = FabricaEventos.PessoaCriadaNoCaixa(pessoa, Guid.CreateVersion7());
        Assert.False((await repo.CadastrarAsync(pessoa, evento, Ct)).JaExistia);

        Assert.Equal(DesfechoPush.Enviado, (await amb.Envio.EnviarAsync(Ct)).Desfecho);

        Assert.Equal("pessoa", amb.Api.EventosRecebidos[evento.Id]["agregado_tipo"]!.GetValue<string>());
        await using var db = amb.Fabrica.CreateDbContext();
        var linha = await db.PessoasLocais.AsNoTracking().SingleAsync(Ct);
        Assert.Equal((StatusPessoaLocal.Incorporada, (Guid?)definitiva), (linha.Status, linha.PessoaIdFinal));
        Assert.Equal(StatusEventoSaida.Confirmado, (await EventoAsync(amb, evento.Id)).Status);
        // Ainda sem a pessoa definitiva no espelho, a busca do F5 continua mostrando a local (um resultado só).
        var achados = await new ConsultasVendaLocal(amb.Fabrica).BuscarClientesAsync("maria souza", Ct);
        Assert.Equal(pessoa.Id, Assert.Single(achados).Id);
    }

    [Fact]
    public async Task Cadastro_rapido_retido_e_resolvido_no_erp_o_heartbeat_marca_a_linha_incorporada()
    {
        // F3-B38 (SYNC 9.18): o pessoa.criada_no_caixa ficou retido na nuvem; o ERP o reprocessa e o eventos_resolvidos
        // do heartbeat traz o "aplicado" com o pessoa_id_final: a linha local é incorporada no mesmo commit da confirmação.
        var definitiva = Guid.CreateVersion7();
        using var amb = await ProntoAsync(api =>
        {
            api.VersoesSchema["pessoa.criada_no_caixa"] = [1];
            api.StatusPorTipo["pessoa.criada_no_caixa"] = "retido";
        });
        var pessoa = new PessoaLocalRegistro
        {
            Id = Guid.CreateVersion7(),
            Tipo = "PF",
            Nome = "MARIA SOUZA",
            CpfCnpj = "11144477735",
            CriadoEm = amb.Relogio.Agora,
            CriadoPorId = CaixaDaFixture.Maria,
        };
        var repo = new RepositorioPessoasLocais(amb.Fabrica, amb.Relogio, new GravadorOutbox(amb.RelogioSync, amb.Maquina.VersaoApp));
        var evento = FabricaEventos.PessoaCriadaNoCaixa(pessoa, Guid.CreateVersion7());
        Assert.False((await repo.CadastrarAsync(pessoa, evento, Ct)).JaExistia);
        Assert.Equal(DesfechoPush.Enviado, (await amb.Envio.EnviarAsync(Ct)).Desfecho);
        Assert.Equal(StatusEventoSaida.Rejeitado, (await EventoAsync(amb, evento.Id)).Status);
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var retida = await db.PessoasLocais.AsNoTracking().SingleAsync(Ct);
            Assert.Equal((StatusPessoaLocal.Pendente, (Guid?)null), (retida.Status, retida.PessoaIdFinal));
        }

        amb.Api.EventosResolvidos.Add(new JsonObject
        {
            ["evento_id"] = evento.Id.ToString("D"),
            ["status"] = "aplicado",
            ["versao_nuvem"] = 4_001L,
            ["versao_nuvem_fim"] = 4_001L,
            ["resultado"] = new JsonObject { ["pessoa_id_final"] = definitiva.ToString("D"), ["mesclada"] = true, ["motivo"] = "mesclada_cpf" },
        });
        using var ciclo = amb.CriarCiclo();
        ciclo.Iniciar();
        await AmbienteSync.EsperarAsync(() => amb.Api.EventosResolvidos.Count == 0, "ack do cadastro resolvido");

        Assert.Equal(StatusEventoSaida.Confirmado, (await EventoAsync(amb, evento.Id)).Status);
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var linha = await db.PessoasLocais.AsNoTracking().SingleAsync(Ct);
            Assert.Equal((StatusPessoaLocal.Incorporada, (Guid?)definitiva), (linha.Status, linha.PessoaIdFinal));
        }
    }

    [Fact]
    public async Task Api_sem_o_tipo_anunciado_bloqueia_a_abertura_sem_gravar_nada_e_a_auditoria_continua()
    {
        // A API da 1B (só os tipos dela no versoes_schema): o caixa.aberto voltaria SCHEMA_DESCONHECIDO e pararia o lote.
        using var amb = await ProntoAsync(api => api.VersoesSchema = new(StringComparer.Ordinal)
        {
            ["auditoria.registros"] = [1],
            ["terminal.configuracao_alterada"] = [1],
        });
        var caixa = Caixa(amb);
        Assert.False(await caixa.TipoAceitoAsync("caixa.aberto", ct: Ct));
        var evento = FabricaEventosCaixa.CaixaAberto(CaixaDaFixture.SessaoAberta(), CaixaDaFixture.Abertura(), null, Guid.CreateVersion7());

        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => caixa.AbrirAsync(CaixaDaFixture.SessaoAberta(), CaixaDaFixture.Abertura(), evento, Ct));

        Assert.Equal(GravadorOutbox.MensagemTipoNaoAnunciado("caixa.aberto", 1), recusa.Message);
        Assert.Equal((0L, 0L, 0L), (amb.Contar("sessoes_caixa"), amb.Contar("movimentos_caixa"), amb.Contar("eventos_saida")));
        Assert.Equal(0L, (long)amb.Escalar("select ultimo_valor from sequencias_locais where chave = 'evento'")!);
        // O lote de auditoria é da 1B e não depende do anúncio.
        await amb.Terminal.RegistrarAuditoriaAsync("login", CaixaDaFixture.Maria, descricao: "Login de 'maria'", localizacao: "pdv.login", ct: Ct);
        Assert.True(await amb.Outbox.GerarAuditoriaAsync(forcar: true, ct: Ct));

        // A API atualizada anuncia o tipo no próximo handshake: a abertura passa.
        amb.Api.VersoesSchema["caixa.aberto"] = [1];
        using (var ciclo = amb.CriarCiclo())
        {
            await ciclo.HandshakeAsync(Ct);
        }

        Assert.Equal(2, await caixa.AbrirAsync(CaixaDaFixture.SessaoAberta(), CaixaDaFixture.Abertura(), evento, Ct));
    }

    [Fact]
    public async Task Sem_nenhum_handshake_desde_a_migracao_o_caixa_abre_offline()
    {
        // Terminal da 1B atualizado que reabre sem internet: a coluna nasce nula na TabelasCaixa e só o handshake a
        // preenche. O caixa nunca trava por falta de internet (O18); a implantação é API primeiro (padrão até a
        // confirmação do dono, README › decisão 51).
        using var amb = await AmbienteSync.CriarAsync();
        Assert.True((await amb.AtivarAsync()).Ativado);
        Assert.Equal(DBNull.Value, amb.Escalar("select versoes_schema_nuvem from estado_conexao") ?? DBNull.Value);
        var caixa = Caixa(amb);
        Assert.True(await caixa.TipoAceitoAsync("caixa.aberto", ct: Ct));
        var evento = FabricaEventosCaixa.CaixaAberto(CaixaDaFixture.SessaoAberta(), CaixaDaFixture.Abertura(), null, Guid.CreateVersion7());

        Assert.Equal(1, await caixa.AbrirAsync(CaixaDaFixture.SessaoAberta(), CaixaDaFixture.Abertura(), evento, Ct));

        // Depois do primeiro handshake vale o anúncio: a API sem o tipo recusa o próximo fato (aqui, o reforço).
        amb.Api.VersoesSchema = new(StringComparer.Ordinal) { ["auditoria.registros"] = [1], ["caixa.aberto"] = [1] };
        using (var ciclo = amb.CriarCiclo())
        {
            Assert.Equal(Cliente.DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        }

        var reforco = FabricaEventosCaixa.CaixaReforco(CaixaDaFixture.Reforco(), null, null, Guid.CreateVersion7());
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => caixa.RegistrarMovimentoAsync(CaixaDaFixture.Reforco(), reforco, Ct));
        Assert.Equal(GravadorOutbox.MensagemTipoNaoAnunciado("caixa.reforco", 1), recusa.Message);
    }

    [Theory]
    [InlineData("""{"caixa.aberto":[1]}""", "caixa.aberto", 1, true)]
    [InlineData("""{"caixa.aberto":[1]}""", "caixa.aberto", 2, false)]
    [InlineData("""{"caixa.aberto":[1,2]}""", "caixa.aberto", 2, true)]
    [InlineData("""{"venda.finalizada":[1]}""", "caixa.aberto", 1, false)]
    [InlineData(null, "caixa.aberto", 1, true)]
    [InlineData("", "venda.finalizada", 1, true)]
    [InlineData("{}", "caixa.aberto", 1, false)]
    [InlineData("não é json", "caixa.aberto", 1, false)]
    [InlineData(null, "auditoria.registros", 1, true)]
    [InlineData("{}", "terminal.configuracao_alterada", 1, true)]
    // F3-B4: sem handshake só a v1; acima dela, só anunciada (também nos tipos da 1B).
    [InlineData(null, "venda.finalizada", 2, false)]
    [InlineData("", "venda.finalizada", 2, false)]
    [InlineData(null, "auditoria.registros", 2, false)]
    [InlineData("""{"auditoria.registros":[1,2]}""", "auditoria.registros", 2, true)]
    public void Tipo_anunciado_confere_tipo_e_versao(string? versoes, string tipo, int versao, bool aceito) =>
        Assert.Equal(aceito, GravadorOutbox.TipoAnunciado(versoes, tipo, versao));

    [Theory]
    // A maior versão comum: o caixa sabe montar 1, 2 e 3; a nuvem anunciou 1 e 2.
    [InlineData("""{"venda.finalizada":[1,2]}""", "1,2,3", 2)]
    // A nuvem já aceita a v3 e o caixa só monta até a v2 (a API vem antes do PDV, SYNC 17.2).
    [InlineData("""{"venda.finalizada":[1,2,3]}""", "1,2", 2)]
    // A v2 aceita pela API e ainda não anunciada (meio da onda) fica de fora: a v1.
    [InlineData("""{"venda.finalizada":[1]}""", "1,2", 1)]
    // Sem nenhum handshake: sempre a v1, mesmo que a API nova já aceite a v2.
    [InlineData(null, "1,2,3", 1)]
    [InlineData("", "1,2", 1)]
    // Nenhuma versão comum: o tipo não é aplicado pela nuvem (nulo; a tela não deixa começar).
    [InlineData("""{"caixa.aberto":[1]}""", "1,2", null)]
    [InlineData("""{"venda.finalizada":[3]}""", "1,2", null)]
    [InlineData(null, "2", null)]
    public void Versao_para_gravar_e_a_maior_comum_anunciada(string? versoes, string conhecidas, int? esperada)
    {
        var lista = conhecidas.Split(',').Select(n => int.Parse(n, System.Globalization.CultureInfo.InvariantCulture)).ToArray();
        Assert.Equal(esperada, GravadorOutbox.VersaoParaGravar(versoes, "venda.finalizada", lista));
    }

    [Theory]
    [InlineData("""{"venda.finalizada":[1,2]}""", "venda.finalizada", 2, true)]
    [InlineData("""{"venda.finalizada":[1]}""", "venda.finalizada", 2, false)]
    [InlineData("""{"venda.finalizada":[1]}""", "venda.finalizada", 1, true)]
    // Sem handshake, o recurso fica indisponível, ao contrário da gravação da v1.
    [InlineData(null, "venda.finalizada", 2, false)]
    [InlineData(null, "venda.finalizada", 1, false)]
    [InlineData("não é json", "venda.finalizada", 1, false)]
    [InlineData(null, "auditoria.registros", 1, true)]
    public void Recurso_disponivel_so_com_o_anuncio(string? versoes, string tipo, int versao, bool disponivel) =>
        Assert.Equal(disponivel, GravadorOutbox.RecursoDisponivel(versoes, tipo, versao));

    [Fact]
    public async Task Grava_a_maior_versao_comum_anunciada_e_sem_handshake_a_v1_com_o_recurso_indisponivel()
    {
        // Sem handshake: a fábrica escolhe a v1 e a tela nova da onda (venda.finalizada v2) fica fechada.
        using (var semHandshake = await AmbienteSync.CriarAsync())
        {
            Assert.True((await semHandshake.AtivarAsync()).Ativado);
            var caixa = Caixa(semHandshake);
            Assert.Equal(1, await caixa.VersaoParaGravarAsync("venda.finalizada", [1, 2], Ct));
            Assert.False(await caixa.RecursoDisponivelAsync("venda.finalizada", 2, Ct));
            Assert.True(await caixa.TipoAceitoAsync("venda.finalizada", 1, Ct));
            Assert.False(await caixa.TipoAceitoAsync("venda.finalizada", 2, Ct));
        }

        // A API anuncia a v2 no handshake: a fábrica passa a gravar a v2 e o recurso abre.
        using var amb = await ProntoAsync(api => api.VersoesSchema["venda.finalizada"] = [1, 2]);
        var depois = Caixa(amb);
        Assert.Equal(2, await depois.VersaoParaGravarAsync("venda.finalizada", [1, 2, 3], Ct));
        Assert.Equal(1, await depois.VersaoParaGravarAsync("caixa.aberto", [1, 2], Ct));
        Assert.True(await depois.RecursoDisponivelAsync("venda.finalizada", 2, Ct));
        Assert.False(await depois.RecursoDisponivelAsync("venda.finalizada", 3, Ct));
    }

    [Fact]
    public async Task Acoes_de_auditoria_da_fase_3_so_sobem_com_o_recurso_da_onda_anunciado()
    {
        // A API de hoje (sem o venda.finalizada v2 anunciado): a venda suspensa fica no caixa e o login sobe.
        using var amb = await ProntoAsync();
        var daAtivacao = await amb.Outbox.AuditoriaPendenteAsync(Ct);
        await amb.Terminal.RegistrarAuditoriaAsync("login", CaixaDaFixture.Maria, descricao: "Login de 'maria'", localizacao: "pdv.login", ct: Ct);
        await amb.Terminal.RegistrarAuditoriaAsync("venda_suspensa", CaixaDaFixture.Maria, descricao: "Venda suspensa", localizacao: "pdv.venda", ct: Ct);
        await amb.Terminal.RegistrarAuditoriaAsync("comodato_emprestado", CaixaDaFixture.Maria, descricao: "2 cascos", localizacao: "pdv.venda", ct: Ct);
        Assert.Equal(daAtivacao + 1, await amb.Outbox.AuditoriaPendenteAsync(Ct));
        Assert.True(await amb.Outbox.GerarAuditoriaAsync(forcar: true, ct: Ct));
        var primeiro = Assert.Single(await AcoesDosLotesAsync(amb));
        Assert.Contains("login", primeiro);
        Assert.DoesNotContain("venda_suspensa", primeiro);
        Assert.DoesNotContain("comodato_emprestado", primeiro);
        Assert.False(await amb.Outbox.GerarAuditoriaAsync(forcar: true, ct: Ct));

        // O handshake anuncia a onda R3: a venda suspensa sobe no próximo lote; o comodato (onda R4) continua no caixa.
        amb.Api.VersoesSchema["venda.finalizada"] = [1, 2];
        using (var ciclo = amb.CriarCiclo())
        {
            await ciclo.HandshakeAsync(Ct);
        }

        Assert.Equal(1, await amb.Outbox.AuditoriaPendenteAsync(Ct));
        Assert.True(await amb.Outbox.GerarAuditoriaAsync(forcar: true, ct: Ct));
        Assert.Equal(new[] { "venda_suspensa" }, (await AcoesDosLotesAsync(amb))[1]);
        Assert.Equal(0, await amb.Outbox.AuditoriaPendenteAsync(Ct));
    }

    /// <summary>As ações de cada lote <c>auditoria.registros</c> gravado no outbox, na ordem dos lotes.</summary>
    private static async Task<List<string[]>> AcoesDosLotesAsync(AmbienteSync amb)
    {
        await using var db = amb.Fabrica.CreateDbContext();
        var lotes = await db.EventosSaida.AsNoTracking().Where(e => e.Tipo == OutboxSync.TipoAuditoria)
            .OrderBy(e => e.SequenciaTerminal).Select(e => e.Payload).ToListAsync(Ct);
        return [.. lotes.Select(p => JsonNode.Parse(p)!["registros"]!.AsArray().Select(r => r!["acao"]!.GetValue<string>()).ToArray())];
    }

    [Fact]
    public async Task Hora_do_envelope_e_monotonica_e_marca_relogio_regrediu_quando_nao_aplica()
    {
        using var amb = await ProntoAsync();
        var caixa = Caixa(amb);
        var agora = amb.Relogio.Agora;
        var sessao = CaixaDaFixture.SessaoAberta();
        sessao.AbertaEm = agora;
        sessao.FundoTroco = 0m;
        await caixa.AbrirAsync(sessao, null, FabricaEventosCaixa.CaixaAberto(sessao, null, null, Guid.CreateVersion7()), Ct);

        // 30 s antes do anterior (ajuste pequeno do relógio): o envelope vai 1 ms depois dele, o payload fica com a hora dele.
        var reforco = CaixaDaFixture.Reforco();
        reforco.OcorridoEm = agora.AddSeconds(-30);
        var evento = FabricaEventosCaixa.CaixaReforco(reforco, null, null, Guid.CreateVersion7());
        await caixa.RegistrarMovimentoAsync(reforco, evento, Ct);
        var linha = await EventoAsync(amb, evento.Id);
        Assert.Equal((agora.AddMilliseconds(1), (bool?)null), (linha.OcorridoEm, linha.RelogioRegrediu));

        // Mais de 2 min antes (o anterior estava adiantado): não segura no futuro; usa a hora do fato e marca a regressão.
        var outro = CaixaDaFixture.Reforco();
        outro.Id = Guid.CreateVersion7();
        outro.OcorridoEm = agora.AddMinutes(-10);
        var regrediu = FabricaEventosCaixa.CaixaReforco(outro, null, null, Guid.CreateVersion7());
        await caixa.RegistrarMovimentoAsync(outro, regrediu, Ct);
        var envelope = OutboxSync.Envelope(await EventoAsync(amb, regrediu.Id), (await amb.Terminal.ObterIdentidadeAsync(Ct))!, amb.Maquina.VersaoApp);
        Assert.Equal((Protocolo.FormatoProtocolo.DataHora(agora.AddMinutes(-10)), (bool?)true), (envelope.OcorridoEm, envelope.RelogioRegrediu));

        // C16: auditoria local `relogio_regrediu` no mesmo commit (o anterior estava em agora + 1 ms: recuo de 600 001 ms),
        // uma por regressão (o evento seguinte compara com o marcado e segue a monotonicidade normal, sem outra auditoria).
        var depois = CaixaDaFixture.Reforco();
        depois.Id = Guid.CreateVersion7();
        depois.OcorridoEm = agora.AddMinutes(-9);
        await caixa.RegistrarMovimentoAsync(depois, FabricaEventosCaixa.CaixaReforco(depois, null, null, Guid.CreateVersion7()), Ct);
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var auditoria = await db.LogAuditoriaLocal.AsNoTracking().Where(l => l.Acao == GravadorOutbox.AcaoRelogioRegrediu).ToListAsync(Ct);
            var registroLocal = Assert.Single(auditoria);
            Assert.Equal(("eventos_saida", (Guid?)regrediu.Id, "pdv.relogio", (Guid?)CaixaDaFixture.Sessao), (
                registroLocal.Entidade, registroLocal.RegistroId, registroLocal.Localizacao, registroLocal.SessaoCaixaId));
            Assert.Equal(agora.AddMinutes(-10), registroLocal.OcorridoEm);
            var dados = JsonNode.Parse(registroLocal.Depois!)!;
            Assert.Equal((regrediu.Id.ToString("D"), 3L, "caixa.reforco", 600_001L), (
                dados["evento_id"]!.GetValue<string>(), dados["sequencia"]!.GetValue<long>(), dados["tipo"]!.GetValue<string>(),
                dados["recuo_ms"]!.GetValue<long>()));
            Assert.Equal(Protocolo.FormatoProtocolo.DataHora(agora.AddMilliseconds(1)), dados["ultimo_ocorrido_em"]!.GetValue<string>());
            Assert.Equal(Protocolo.FormatoProtocolo.DataHora(agora.AddMinutes(-10)), dados["ocorrido_em"]!.GetValue<string>());
            Assert.StartsWith("Relógio regrediu: o evento anterior estava 10 min à frente", registroLocal.Descricao);
        }

        // Sobe no lote `auditoria.registros` (a ação está no catálogo da nuvem) e chega à "nuvem" com as horas.
        Assert.True(await amb.Outbox.GerarAuditoriaAsync(forcar: true, ct: Ct));
        Assert.Equal(DesfechoPush.Enviado, (await amb.Envio.EnviarAsync(Ct)).Desfecho);
        Guid lote;
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            lote = await db.EventosSaida.AsNoTracking().Where(e => e.Tipo == OutboxSync.TipoAuditoria).Select(e => e.Id).SingleAsync(Ct);
        }

        var registro = Assert.Single(amb.Api.EventosRecebidos[lote]["payload"]!["registros"]!.AsArray(),
            r => r!["acao"]!.GetValue<string>() == "relogio_regrediu")!;
        Assert.Equal(regrediu.Id.ToString("D"), registro["registro_id"]!.GetValue<string>());
        Assert.Equal(600_001L, registro["depois"]!["recuo_ms"]!.GetValue<long>());
    }

    [Fact]
    public async Task Venda_finalizada_declara_a_sessao_e_grava_o_relogio_confiavel_do_envelope()
    {
        using var amb = await ProntoAsync();
        var relogio = new RelogioNaoConfiavel(amb.Relogio);
        var vendas = new RepositorioVendas(amb.Fabrica, amb.Relogio, new GravadorOutbox(relogio, amb.Maquina.VersaoApp));
        var agora = amb.Relogio.Agora;
        // A venda é da sessão aberta deste terminal (C11a: o repositório confere no encerramento).
        var sessao = CaixaDaFixture.SessaoAberta();
        sessao.FundoTroco = 0m;
        await Caixa(amb).AbrirAsync(sessao, null, FabricaEventosCaixa.CaixaAberto(sessao, null, null, Guid.CreateVersion7()), Ct);
        var contexto = new ContextoVenda(amb.Api.TerminalId, ApiFalsa.LojaId, 1, ApiFalsa.CaixaId, 2, CaixaDaFixture.Sessao);
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await vendas.ReservarNumeroVendaAsync(Ct), contexto, CaixaDaFixture.Maria, agora);
        venda.AdicionarItem(new ProdutoResolvido(new ProdutoVenda(Guid.CreateVersion7(), 1, null, "ÁGUA", "UN", 2.50m)), 1m, "789", agora);
        venda.IniciarPagamento();
        venda.LancarPagamento(new FormaPagamentoInfo(Guid.CreateVersion7(), "Dinheiro", "01", "dinheiro", true), 2.50m, agora);
        var eventoId = Guid.CreateVersion7();
        venda.Finalizar(agora, eventoId);

        Assert.Equal(2, await vendas.EncerrarAsync(venda, FabricaEventos.VendaFinalizada(venda, eventoId), ct: Ct));

        var envelope = OutboxSync.Envelope(await EventoAsync(amb, eventoId), (await amb.Terminal.ObterIdentidadeAsync(Ct))!, amb.Maquina.VersaoApp);
        Assert.Equal(new[] { new Protocolo.DependenciaEvento("sessao_caixa", CaixaDaFixture.Sessao) }, envelope.Dependencias);
        Assert.Equal(((Guid?)CaixaDaFixture.Maria, (Guid?)CaixaDaFixture.Sessao, (bool?)false), (envelope.UsuarioId, envelope.Contexto.SessaoCaixaId, envelope.RelogioConfiavel));
        // T5: a coluna da venda acompanha o envelope (a nuvem não recebe `relogio_confiavel` no payload).
        Assert.Equal(0L, (long)amb.Escalar($"select relogio_confiavel from vendas where id = '{venda.Id:D}'")!);
    }

    [Fact]
    public void DuracaoLegivel_mesmas_faixas_do_shared()
    {
        // As mesmas do `duracaoLegivel` do @genesis/shared (alerta da nuvem e coluna "Relógio" do ERP).
        Assert.Equal(
            new[] { "45 s", "7 min", "3 h", "3 h 12 min", "47 h", "3 dias", "12 dias" },
            new[]
            {
                TimeSpan.FromSeconds(45), TimeSpan.FromMinutes(-7), TimeSpan.FromHours(3), TimeSpan.FromMinutes(192),
                TimeSpan.FromHours(47), TimeSpan.FromHours(72), TimeSpan.FromDays(12),
            }.Select(GravadorOutbox.DuracaoLegivel));
    }

    /// <summary>Relógio sem amostra no boot atual (12.2): a hora vale, mas <c>relogio_confiavel = false</c>.</summary>
    private sealed class RelogioNaoConfiavel(IRelogio relogio) : IRelogioOutbox
    {
        public HoraDoFato HoraDoFato(DateTimeOffset? ultimoOcorridoEm, DateTimeOffset? fato = null) =>
            Data.Outbox.HoraDoFato.Calcular(relogio.Agora, 1500, confiavel: false, ultimoOcorridoEm, fato);
    }
}
