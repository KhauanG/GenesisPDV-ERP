using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Convencoes;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Manutencao;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Ciclo;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Protocolo;
using GenesisPDV.Sync.Pull;
using Microsoft.Data.Sqlite;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// A ressincronização em sombra com o pull de verdade (F3-B68; SYNC 6.11; README › decisão 149): o
/// <c>ressincronizar_fluxo</c> do catálogo com o caixa vendendo troca o espelho sem perder venda nem dado local e tira a linha
/// que saiu do filtro sem exclusão; o vale e o orçamento locais (criados aqui ou com evento pendente) ficam como estão e a
/// versão da nuvem deles entra quando o evento sobe; sem espaço no disco, o fluxo vai pelo caminho de antes; a sombra
/// interrompida retoma do cursor dela; a nuvem restaurada no meio recomeça a sombra do zero; a sombra órfã sai.
/// </summary>
public sealed class RessincronizacaoSombraTests
{
    private static readonly Guid Sessao = Guid.Parse("01a18768-0000-7000-8000-00000000c0de");
    private static int _sequencia;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static JsonObject Marca(string id, string descricao) => new() { ["id"] = id, ["descricao"] = descricao, ["excluido_em"] = null };

    private static JsonObject Vale(string id, int sequencia, string saldo) => new()
    {
        ["id"] = id,
        ["codigo"] = CodigoVale.MontarVale(1, 1, sequencia),
        ["tipo"] = "vale_troca",
        ["pessoa_id"] = null,
        ["loja_emissao_id"] = "01a18768-0000-7000-8000-0000000000a1",
        ["terminal_emissao_id"] = null,
        ["valor_original"] = "50.00",
        ["saldo"] = saldo,
        ["validade"] = DatasVale.Validade,
        ["status"] = "ativo",
        ["origem_tipo"] = "manual",
        ["origem_id"] = null,
        ["conferencia_hash"] = null,
        ["emitido_em"] = DatasVale.Emitido,
        ["emitido_por_id"] = "01a18768-0000-7000-8000-0000000000a2",
        ["cancelado_em"] = null,
        ["cancelado_por_id"] = null,
        ["motivo_cancelamento"] = null,
        ["criado_em"] = DatasVale.Emitido,
        ["atualizado_em"] = DatasVale.Atualizado,
        ["excluido_em"] = null,
    };

    private static async Task<AmbienteSync> AtivadoComCargaAsync(params (string Fluxo, string Tabela, JsonObject Linha)[] linhas)
    {
        var amb = await AmbienteSync.CriarAsync();
        amb.Api.IntervaloS = 3600;
        Assert.True((await amb.AtivarAsync()).Ativado);
        amb.Api.PublicarLojaECaixa();
        foreach (var (fluxo, tabela, linha) in linhas)
        {
            amb.Api.Publicar(fluxo, tabela, linha);
        }

        await amb.Carga.ExecutarAsync(ct: Ct);
        Assert.True(await CargaInicial.LoginLiberadoAsync(amb.Fabrica, Ct));
        return amb;
    }

    [Fact]
    public async Task Ressincronizar_o_catalogo_com_o_caixa_vendendo_troca_o_espelho_sem_perder_venda_nem_dado_local()
    {
        var (fica, sai, outra) = (Novo(), Novo(), Novo());
        using var amb = await AtivadoComCargaAsync(
            ("catalogo", "marcas", Marca(sai, "MARCA QUE SAI DO FILTRO")),
            ("catalogo", "marcas", Marca(outra, "OUTRA MARCA")),
            ("catalogo", "marcas", Marca(fica, "MARCA QUE FICA")));
        var (repo, venda) = await VendaEmAndamentoAsync(amb);
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            db.Set<PessoaLocalRegistro>().Add(new PessoaLocalRegistro
            {
                Id = Guid.CreateVersion7(),
                Tipo = "PF",
                Nome = "CLIENTE DO CADASTRO RAPIDO",
                CriadoEm = amb.Relogio.Agora,
                CriadoPorId = Guid.CreateVersion7(),
            });
            await db.SaveChangesAsync(Ct);
        }

        var outbox = amb.Contar("eventos_saida");

        // Na nuvem: a marca saiu do filtro do caixa sem exclusão (some do pull, sem tombstone) e a outra mudou.
        amb.Api.Nuvem.RemoveAll(l => l.Tabela == "marcas" && (string?)l.Linha["id"] == sai);
        var nova = amb.Api.Publicar("catalogo", "marcas", Marca(fica, "MARCA QUE FICA NOVA"));
        // Uma página por marca: o caixa vende entre as páginas e no meio da troca.
        amb.Sombra.LimitePagina = 1;
        var agora = amb.Relogio.Agora;
        Task? concorrente = null;
        amb.AoPassoSombra = async passo =>
        {
            if (passo == "copia:marcas")
            {
                venda.AdicionarItem(Item("CERVEJA LATA 350ML", 4.50m), 2m, null, agora);
                await repo.SalvarEmAndamentoAsync(venda, ct: Ct);
            }
            else if (passo == "na-troca")
            {
                venda.AdicionarItem(Item("ÁGUA CRYSTAL 500ML", 2.50m), 1m, null, agora);
                concorrente = Task.Run(() => repo.SalvarEmAndamentoAsync(venda, ct: Ct), Ct);
                await Task.Delay(100, Ct);
            }
        };

        amb.Api.Comandar(TiposComando.RessincronizarFluxo, new JsonObject { ["fluxo"] = "catalogo" });
        var ack = Assert.Single(await amb.Comandos.ProcessarAsync([.. amb.Api.Comandos], Ct));
        Assert.Equal("executado", ack.Status);
        Assert.True(ack.Resultado!.Value.GetProperty("sombra").GetBoolean());
        var pullsAntes = Pulls(amb.Api).Count;
        using var ciclo = amb.CriarCiclo();
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        ciclo.Iniciar();
        // A marca sai na transação da troca, e o arquivo da sombra logo depois do commit: espera-se pelos dois.
        await AmbienteSync.EsperarAsync(
            () => (long)amb.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'catalogo'")! == 0
                && (long)amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'")! == nova
                && !File.Exists(SombraRessincronizacao.Caminho(amb.Fabrica.CaminhoBanco)),
            "a sombra do catálogo trocada e apagada", 20_000);
        await concorrente!;

        Assert.Null(amb.Escalar($"select descricao from marcas where id = '{sai}'"));
        Assert.Equal(("MARCA QUE FICA NOVA", "OUTRA MARCA"), ((string)amb.Escalar($"select descricao from marcas where id = '{fica}'")!,
            (string)amb.Escalar($"select descricao from marcas where id = '{outra}'")!));
        var recuperada = (await repo.ObterVendaAtualAsync(Ct))!;
        Assert.Equal(venda.Id, recuperada.Id);
        Assert.Equal(3, recuperada.Itens.Count);
        Assert.Equal(13.50m, recuperada.Total);
        Assert.Equal(outbox, amb.Contar("eventos_saida"));
        Assert.Equal(1L, amb.Contar("pessoas_locais"));
        Assert.Equal(0L, amb.Escalar("select count(*) from sqlite_master where name like '%\\_\\_novo' escape '\\'"));
        var detalhes = JsonNode.Parse((string)amb.Escalar($"select detalhes from log_local where detalhes like '%\"{CodigoOcorrencia.Ressincronizacao.Codigo}\"%'")!)!;
        Assert.Equal(("catalogo", 1L), (detalhes["fluxo"]!.GetValue<string>(), detalhes["removidas"]!.GetValue<long>()));
        // A sombra baixou do zero, página a página, sem o pull normal do catálogo no meio (ele seguiu do cursor da sombra).
        var catalogo = Pulls(amb.Api).Skip(pullsAntes).Where(p => p.Fluxo == "catalogo").Select(p => p.Desde).ToList();
        Assert.Equal(0L, catalogo[0]);
        Assert.Equal(catalogo.Order(), catalogo);
        Assert.True(await CargaInicial.LoginLiberadoAsync(amb.Fabrica, Ct));
    }

    [Fact]
    public async Task Vale_local_e_o_de_evento_pendente_ficam_e_a_versao_da_nuvem_entra_quando_o_evento_sobe()
    {
        var (livre, local, comEvento, saiu) = (Novo(), Novo(), Novo(), Novo());
        using var amb = await AtivadoComCargaAsync(
            ("pessoas", "vales", Vale(saiu, 4, "50.00")),
            ("pessoas", "vales", Vale(livre, 1, "50.00")),
            ("pessoas", "vales", Vale(local, 2, "50.00")),
            ("pessoas", "vales", Vale(comEvento, 3, "50.00")));
        // O vale criado aqui (a nuvem ainda não confirmou) e o com a utilização na venda ainda a subir.
        Executar(amb, $"update vales set criado_localmente = 1, saldo = 4000 where id = '{local}'");
        Executar(amb, $"update vales set saldo = 3000 where id = '{comEvento}'");
        var evento = InserirEvento(amb, "venda.finalizada", "venda", Novo());
        InserirMovimento(amb, comEvento, evento, -2000);
        amb.Api.Nuvem.RemoveAll(l => l.Tabela == "vales" && (string?)l.Linha["id"] == saiu);
        amb.Api.Publicar("pessoas", "vales", Vale(livre, 1, "45.00"));
        var versaoNuvem = amb.Api.Publicar("pessoas", "vales", Vale(comEvento, 3, "25.00"));
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'pessoas'");

        var r = await amb.Sombra.ExecutarAsync("pessoas", Ct);

        Assert.Equal(DesfechoSombra.Trocada, r.Desfecho);
        Assert.Equal((2L, 1L, 1L), (r.Troca!.Preservadas, r.Troca.Adiadas, r.Troca.Removidas));
        Assert.Equal(0L, amb.Escalar($"select count(*) from vales where id = '{saiu}'"));
        Assert.Equal((4500L, 4000L, 3000L), (Saldo(amb, livre), Saldo(amb, local), Saldo(amb, comEvento)));
        Assert.Equal(1L, amb.Escalar($"select criado_localmente from vales where id = '{local}'"));
        Assert.Equal(versaoNuvem, amb.Escalar($"select versao from alteracoes_adiadas where tabela = 'vales' and registro_id = '{comEvento}'"));

        // O evento sobe: a página seguinte do pull aplica a versão adiada.
        Executar(amb, $"update eventos_saida set status = 'confirmado' where id = '{evento}'");
        await amb.Aplicador.AplicarAsync(PaginaVazia("pessoas", r.Cursor), ct: Ct);
        Assert.Equal(2500L, Saldo(amb, comEvento));
        Assert.Equal(versaoNuvem, amb.Escalar($"select versao from vales where id = '{comEvento}'"));
        Assert.Equal(0L, amb.Contar("alteracoes_adiadas"));
    }

    [Fact]
    public async Task Orcamento_com_evento_pendente_fica_com_os_itens_e_o_outro_sai_do_caixa()
    {
        var (convertido, item, outro, itemOutro) = (Novo(), Novo(), Novo(), Novo());
        using var amb = await AtivadoComCargaAsync(
            ("operacao", "orcamentos", OrcamentosPullTests.Orcamento(outro, "aberto", "outro")),
            ("operacao", "itens_orcamento", OrcamentosPullTests.Item(itemOutro, outro, "1.000")),
            ("operacao", "orcamentos", OrcamentosPullTests.Orcamento(convertido, "aberto", "o do caixa")),
            ("operacao", "itens_orcamento", OrcamentosPullTests.Item(item, convertido, "2.000")));
        // O caixa converteu o orçamento e o evento ainda não subiu; na nuvem o outro saiu do filtro.
        var evento = InserirEvento(amb, "orcamento.convertido", "orcamento", convertido);
        Executar(amb, $"update orcamentos set status = 'convertido' where id = '{convertido}'");
        amb.Api.Nuvem.RemoveAll(l => (string?)l.Linha["id"] == outro || (string?)l.Linha["id"] == itemOutro);
        amb.Api.Publicar("operacao", "orcamentos", OrcamentosPullTests.Orcamento(convertido, "aberto", "editado no ERP"));
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'operacao'");

        var r = await amb.Sombra.ExecutarAsync("operacao", Ct);

        Assert.Equal(DesfechoSombra.Trocada, r.Desfecho);
        Assert.Equal(("convertido", 1L), ((string)amb.Escalar($"select status from orcamentos where id = '{convertido}'")!, amb.Contar("itens_orcamento")));
        Assert.Equal(0L, amb.Escalar($"select count(*) from orcamentos where id = '{outro}'"));
        Assert.Equal(1L, amb.Escalar($"select count(*) from alteracoes_adiadas where registro_id = '{convertido}'"));
        // A coluna gerada (`valido_ate`) foi refeita pelo SQLite na tabela nova.
        Assert.NotNull(amb.Escalar($"select valido_ate from orcamentos where id = '{convertido}'"));

        // O evento subiu: a adiada (a linha da sombra, pelo `LinhaNuvemJson`) entra como se tivesse descido pelo pull.
        Executar(amb, $"update eventos_saida set status = 'confirmado', versao_nuvem = {r.Cursor}, versao_nuvem_fim = {r.Cursor} where id = '{evento}'");
        await amb.Aplicador.AplicarAsync(PaginaVazia("operacao", r.Cursor), ct: Ct);
        Assert.Equal(("aberto", r.Cursor), ((string)amb.Escalar($"select status from orcamentos where id = '{convertido}'")!,
            (long)amb.Escalar($"select versao from orcamentos where id = '{convertido}'")!));
        Assert.Contains("editado no ERP", (string)amb.Escalar($"select observacoes from orcamentos where id = '{convertido}'")!, StringComparison.Ordinal);
        Assert.Equal(0L, amb.Contar("alteracoes_adiadas"));
        Assert.NotNull(amb.Escalar($"select valido_ate from orcamentos where id = '{convertido}'"));
    }

    [Fact]
    public async Task Purga_e_recarga_da_janela_ficam_paradas_no_fluxo_com_a_sombra_baixando()
    {
        var vales = Enumerable.Range(1, 3).Select(_ => Novo()).ToList();
        using var amb = await AtivadoComCargaAsync([.. vales.Select((v, i) => ("pessoas", "vales", Vale(v, i + 1, "50.00")))]);
        var cursor = (long)amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'pessoas'")!;
        // Parado há mais que a janela de 90 dias: sem a sombra, o ciclo descartaria a cópia dos vales e recarregaria do zero.
        Executar(amb, $"update estado_sincronizacao set ressincronizar = 1, ultimo_pull_sucesso_em = '{DataHoraUtcTexto.Formatar(amb.Relogio.Agora.AddDays(-120))}' where fluxo = 'pessoas'");
        amb.Sombra.LimitePagina = 1;
        amb.Sombra.PaginasPorCiclo = 1;
        var pullsAntes = Pulls(amb.Api).Count;
        using var ciclo = amb.CriarCiclo();
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        ciclo.Iniciar();
        // O ciclo passou pela sombra dos vales (uma página) e seguiu até o último fluxo.
        await AmbienteSync.EsperarAsync(
            () => Pulls(amb.Api).Skip(pullsAntes).Any(p => p.Fluxo == "operacao"), "o ciclo chegou ao último fluxo", 20_000);

        Assert.Equal(3L, amb.Contar("vales"));
        Assert.Equal((cursor, 1L), ((long)amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'pessoas'")!,
            (long)amb.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'pessoas'")!));
        Assert.Equal([0L], Pulls(amb.Api).Skip(pullsAntes).Where(p => p.Fluxo == "pessoas").Select(p => p.Desde));
        Assert.True((await SombraRessincronizacao.LerAsync(amb.Fabrica.CaminhoBanco, Ct))!.Cursor > 0);
    }

    [Fact]
    public async Task Sem_espaco_no_disco_o_fluxo_vai_pelo_caminho_de_antes_com_a_ocorrencia()
    {
        var marca = Novo();
        using var amb = await AtivadoComCargaAsync(("catalogo", "marcas", Marca(marca, "MARCA")));
        amb.EspacoLivre = _ => 1024;
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'catalogo'");
        var cursor = (long)amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'")!;

        var r = await amb.Sombra.ExecutarAsync("catalogo", Ct);

        Assert.Equal((DesfechoSombra.SemEspaco, 0L), (r.Desfecho, r.Cursor));
        Assert.False(File.Exists(SombraRessincronizacao.Caminho(amb.Fabrica.CaminhoBanco)));
        // O caminho de antes (F3-B71): a versão local vira -cursor, cursor 0, a marca atendida.
        Assert.Equal(-cursor, amb.Escalar($"select versao from marcas where id = '{marca}'"));
        Assert.Equal((0L, 0L), ((long)amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'")!,
            (long)amb.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'catalogo'")!));
        var detalhes = JsonNode.Parse((string)amb.Escalar($"select detalhes from log_local where detalhes like '%\"{CodigoOcorrencia.RessincronizacaoSemEspaco.Codigo}\"%'")!)!;
        Assert.Equal(1024L, detalhes["livre_bytes"]!.GetValue<long>());
    }

    [Fact]
    public async Task Sombra_interrompida_retoma_do_cursor_dela_sem_baixar_de_novo_o_que_ja_tinha()
    {
        var marcas = Enumerable.Range(0, 5).Select(_ => Novo()).ToList();
        using var amb = await AtivadoComCargaAsync([.. marcas.Select(m => ("catalogo", "marcas", Marca(m, $"MARCA {m[^4..]}")))]);
        var espelho = Linhas(amb, "select id || versao from marcas order by id");
        amb.Sombra.LimitePagina = 1;
        amb.Sombra.PaginasPorCiclo = 2;
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'catalogo'");
        var pullsAntes = Pulls(amb.Api).Count;

        // O limite do ciclo: duas páginas e para; o espelho de sempre continua em uso.
        var primeira = await amb.Sombra.ExecutarAsync("catalogo", Ct);
        Assert.Equal(DesfechoSombra.EmAndamento, primeira.Desfecho);
        Assert.Equal(espelho, Linhas(amb, "select id || versao from marcas order by id"));
        Assert.Equal(primeira.Cursor, (await SombraRessincronizacao.LerAsync(amb.Fabrica.CaminhoBanco, Ct))!.Cursor);

        // A rede cai na página seguinte: a sombra fica como estava.
        var falhou = false;
        amb.Api.AoPuxar = envio =>
        {
            if (falhou || !envio.Consulta.Contains("fluxo=catalogo", StringComparison.Ordinal))
            {
                return null;
            }

            falhou = true;
            return new HttpResponseMessage(HttpStatusCode.ServiceUnavailable);
        };
        await Assert.ThrowsAnyAsync<Exception>(() => amb.Sombra.ExecutarAsync("catalogo", Ct));
        Assert.Equal(primeira.Cursor, (await SombraRessincronizacao.LerAsync(amb.Fabrica.CaminhoBanco, Ct))!.Cursor);

        amb.Sombra.PaginasPorCiclo = 50;
        var fim = await amb.Sombra.ExecutarAsync("catalogo", Ct);

        Assert.Equal(DesfechoSombra.Trocada, fim.Desfecho);
        Assert.Equal(espelho, Linhas(amb, "select id || versao from marcas order by id"));
        var desde = Pulls(amb.Api).Skip(pullsAntes).Where(p => p.Fluxo == "catalogo").Select(p => p.Desde).ToList();
        Assert.Single(desde, 0L);
        // A página que falhou foi pedida de novo do mesmo cursor; nenhuma outra se repetiu.
        Assert.Equal(desde.Count - 1, desde.Distinct().Count());
    }

    [Fact]
    public async Task Nuvem_restaurada_no_meio_da_sombra_recomeca_do_zero_e_fica_com_o_que_a_nuvem_tem()
    {
        var marcas = Enumerable.Range(0, 4).Select(_ => Novo()).ToList();
        using var amb = await AtivadoComCargaAsync([.. marcas.Select(m => ("catalogo", "marcas", Marca(m, "MARCA")))]);
        amb.Sombra.LimitePagina = 1;
        amb.Sombra.PaginasPorCiclo = 3;
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'catalogo'");
        var pullsAntes = Pulls(amb.Api).Count;
        var primeira = await amb.Sombra.ExecutarAsync("catalogo", Ct);
        Assert.Equal(DesfechoSombra.EmAndamento, primeira.Desfecho);

        // A nuvem volta de um backup anterior ao que a sombra já baixou: o teto fica abaixo do cursor da sombra.
        amb.Api.Nuvem.RemoveAll(l => l.Versao >= primeira.Cursor);
        var teto = amb.Api.Nuvem.Max(l => l.Versao);
        amb.Sombra.PaginasPorCiclo = 50;
        var fim = await amb.Sombra.ExecutarAsync("catalogo", Ct);

        Assert.Equal((DesfechoSombra.Trocada, teto), (fim.Desfecho, fim.Cursor));
        var naNuvem = amb.Api.Nuvem.Where(l => l.Tabela == "marcas").Select(l => (string)l.Linha["id"]!).Order().ToList();
        Assert.Equal(string.Join(';', naNuvem), Linhas(amb, "select id from marcas order by id"));
        var desde = Pulls(amb.Api).Skip(pullsAntes).Where(p => p.Fluxo == "catalogo").Select(p => p.Desde).ToList();
        Assert.Equal(2, desde.Count(d => d == 0));
    }

    [Fact]
    public async Task Sombra_orfa_sai_no_fim_do_ciclo()
    {
        using var amb = await AtivadoComCargaAsync(("catalogo", "marcas", Marca(Novo(), "MARCA")));
        await SombraRessincronizacao.CriarAsync(amb.Fabrica.CaminhoBanco, "catalogo", amb.Relogio.Agora, Ct);

        // O caixa atendeu a marca pelo caminho simples (ou a versão anterior atendeu): a sombra não serve mais.
        await amb.Sombra.LimparPendenteAsync(Ct);

        Assert.False(File.Exists(SombraRessincronizacao.Caminho(amb.Fabrica.CaminhoBanco)));
    }

    [Fact]
    public void Linha_montada_do_espelho_volta_igual_pelo_conversor_do_pull()
    {
        var tabela = EsquemaNuvem.Tabelas.Single(t => t.Nome == "vales");
        var valores = new Dictionary<string, object?>(StringComparer.Ordinal);
        var json = Vale(Novo(), 7, "12.34");
        foreach (var coluna in tabela.Colunas.Where(c => !c.Gerada))
        {
            valores[coluna.Nome] = ConversorLinha.Converter(coluna, JsonSerializer.SerializeToElement(json[coluna.Nome]));
        }

        var montada = JsonNode.Parse(LinhaNuvemJson.Montar(tabela, valores))!.AsObject();

        foreach (var coluna in tabela.Colunas.Where(c => !c.Gerada && json.ContainsKey(c.Nome)))
        {
            Assert.Equal(json[coluna.Nome]?.ToJsonString(), montada[coluna.Nome]?.ToJsonString());
        }
    }

    [Fact]
    public async Task Disco_cheio_na_copia_da_troca_descarta_a_sombra_e_vai_pelo_caminho_de_antes()
    {
        var marca = Novo();
        using var amb = await AtivadoComCargaAsync(("catalogo", "marcas", Marca(marca, "MARCA")));
        var cursor = (long)amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'")!;
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'catalogo'");
        // A estimativa passou, mas o disco encheu durante o download: a cópia para a `marcas__novo` estoura.
        amb.AoPassoSombra = passo => passo == "copia:marcas" ? throw new SqliteException("database or disk is full", 13) : Task.CompletedTask;

        var r = await amb.Sombra.ExecutarAsync("catalogo", Ct);

        Assert.Equal((DesfechoSombra.SemEspaco, 0L), (r.Desfecho, r.Cursor));
        Assert.False(File.Exists(SombraRessincronizacao.Caminho(amb.Fabrica.CaminhoBanco)));
        Assert.Equal(0L, amb.Escalar("select count(*) from sqlite_master where name like '%\\_\\_novo' escape '\\'"));
        // O caminho de antes (F3-B71): a versão local vira -cursor, cursor 0, a marca atendida; o pull normal segue.
        Assert.Equal(-cursor, amb.Escalar($"select versao from marcas where id = '{marca}'"));
        Assert.Equal((0L, 0L), ((long)amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'")!,
            (long)amb.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'catalogo'")!));
        Assert.Equal(1L, amb.Escalar($"select count(*) from log_local where detalhes like '%\"{CodigoOcorrencia.RessincronizacaoSemEspaco.Codigo}\"%'"));
    }

    [Fact]
    public async Task Troca_que_falha_no_banco_local_tenta_de_novo_e_desiste_depois_do_limite()
    {
        var marca = Novo();
        using var amb = await AtivadoComCargaAsync(("catalogo", "marcas", Marca(marca, "MARCA")));
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'catalogo'");
        amb.AoPassoSombra = passo => passo == "antes-da-troca" ? throw new SqliteException("disk I/O error", 10) : Task.CompletedTask;

        // As primeiras falhas sobem para o ciclo (tenta no próximo), com a sombra e a marca intactas.
        for (var tentativa = 1; tentativa < RessincronizacaoSombra.LimiteFalhasTroca; tentativa++)
        {
            await Assert.ThrowsAsync<SqliteException>(() => amb.Sombra.ExecutarAsync("catalogo", Ct));
            Assert.Equal(tentativa, (await SombraRessincronizacao.LerAsync(amb.Fabrica.CaminhoBanco, Ct))!.FalhasTroca);
            Assert.Equal(1L, amb.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'catalogo'"));
        }

        // A do limite desiste: a sombra sai e o fluxo vai pelo caminho de antes, nunca a cópia repetida em todo ciclo.
        var r = await amb.Sombra.ExecutarAsync("catalogo", Ct);

        Assert.Equal((DesfechoSombra.Desistida, 0L), (r.Desfecho, r.Cursor));
        Assert.False(File.Exists(SombraRessincronizacao.Caminho(amb.Fabrica.CaminhoBanco)));
        Assert.Equal(0L, amb.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'catalogo'"));
        var detalhes = JsonNode.Parse((string)amb.Escalar($"select detalhes from log_local where detalhes like '%\"{CodigoOcorrencia.RessincronizacaoSemSombra.Codigo}\"%'")!)!;
        Assert.Equal("catalogo", detalhes["fluxo"]!.GetValue<string>());
    }

    [Fact]
    public async Task Troca_que_nao_pode_dar_certo_vai_logo_pelo_caminho_de_antes_sem_parar_o_ciclo()
    {
        using var amb = await AtivadoComCargaAsync(("catalogo", "marcas", Marca(Novo(), "MARCA")));
        // Um índice com o DDL fora da forma que a troca sabe reescrever para a `__novo` (o comentário no meio).
        Executar(amb, "CREATE INDEX ix_marcas_fora_da_forma /* fora da forma */ ON marcas (descricao)");
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'catalogo'");

        var r = await amb.Sombra.ExecutarAsync("catalogo", Ct);

        Assert.Equal((DesfechoSombra.Desistida, 0L), (r.Desfecho, r.Cursor));
        Assert.False(File.Exists(SombraRessincronizacao.Caminho(amb.Fabrica.CaminhoBanco)));
        Assert.Equal(0L, amb.Escalar("select count(*) from sqlite_master where name like '%\\_\\_novo' escape '\\'"));
        Assert.Equal(0L, amb.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'catalogo'"));
        Assert.Equal(1L, amb.Escalar($"select count(*) from log_local where detalhes like '%\"{CodigoOcorrencia.RessincronizacaoSemSombra.Codigo}\"%'"));
    }

    [Fact]
    public async Task Dois_fluxos_marcados_esperam_a_vez_sem_descartar_a_sombra_um_do_outro()
    {
        using var amb = await AtivadoComCargaAsync(
            [.. Enumerable.Range(0, 3).Select(_ => ("catalogo", "marcas", Marca(Novo(), "MARCA"))),
             .. Enumerable.Range(1, 3).Select(i => ("pessoas", "vales", Vale(Novo(), i, "50.00")))]);
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo in ('catalogo', 'pessoas')");
        amb.Sombra.LimitePagina = 1;
        amb.Sombra.PaginasPorCiclo = 1;
        var pullsAntes = Pulls(amb.Api).Count;

        // Ciclo a ciclo, na ordem dos fluxos: o catálogo baixa uma página e as pessoas esperam a vez, sem tocar na sombra dele.
        var desfechos = new List<(DesfechoSombra Catalogo, DesfechoSombra Pessoas)>();
        for (var ciclo = 0; ciclo < 20 && amb.Contar("estado_sincronizacao where ressincronizar = 1") > 0; ciclo++)
        {
            var catalogo = (long)amb.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'catalogo'")! == 1
                ? (await amb.Sombra.ExecutarAsync("catalogo", Ct)).Desfecho
                : DesfechoSombra.Trocada;
            var pessoas = (long)amb.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'pessoas'")! == 1
                ? (await amb.Sombra.ExecutarAsync("pessoas", Ct)).Desfecho
                : DesfechoSombra.Trocada;
            desfechos.Add((catalogo, pessoas));
        }

        Assert.Equal(0L, amb.Contar("estado_sincronizacao where ressincronizar = 1"));
        Assert.Contains((DesfechoSombra.EmAndamento, DesfechoSombra.Aguardando), desfechos);
        // Cada sombra baixou do zero uma vez só: nenhuma descartou a outra no meio.
        var pulls = Pulls(amb.Api).Skip(pullsAntes).ToList();
        Assert.Single(pulls, p => p == ("catalogo", 0L));
        Assert.Single(pulls, p => p == ("pessoas", 0L));
        Assert.Equal(2L, amb.Escalar($"select count(*) from log_local where detalhes like '%\"{CodigoOcorrencia.Ressincronizacao.Codigo}\"%'"));
    }

    [Fact]
    public async Task Ressincronizar_todos_com_o_ciclo_troca_cada_fluxo_uma_vez_na_vez_dele()
    {
        using var amb = await AtivadoComCargaAsync(
            [.. Enumerable.Range(0, 3).Select(_ => ("catalogo", "marcas", Marca(Novo(), "MARCA"))),
             .. Enumerable.Range(1, 3).Select(i => ("pessoas", "vales", Vale(Novo(), i, "50.00")))]);
        amb.Sombra.LimitePagina = 1;
        amb.Sombra.PaginasPorCiclo = 2;
        // O que o db:pos-restauracao manda a todos os caixas.
        amb.Api.Comandar(TiposComando.Ressincronizar);
        Assert.Equal("executado", Assert.Single(await amb.Comandos.ProcessarAsync([.. amb.Api.Comandos], Ct)).Status);
        var pullsAntes = Pulls(amb.Api).Count;
        using var ciclo = amb.CriarCiclo();
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        ciclo.Iniciar();
        // O intervalo do teste é de uma hora: o "sincronizar agora" a cada volta puxa o ciclo seguinte.
        await AmbienteSync.EsperarAsync(
            () =>
            {
                if ((long)amb.Escalar("select count(*) from estado_sincronizacao where ressincronizar = 1")! == 0
                    && !File.Exists(SombraRessincronizacao.Caminho(amb.Fabrica.CaminhoBanco)))
                {
                    return true;
                }

                ciclo.SincronizarAgora();
                return false;
            },
            "todos os fluxos trocados", 30_000);

        var pulls = Pulls(amb.Api).Skip(pullsAntes).ToList();
        Assert.Single(pulls, p => p == ("catalogo", 0L));
        Assert.Single(pulls, p => p == ("pessoas", 0L));
        Assert.Equal(3L, amb.Contar("marcas"));
        Assert.Equal(3L, amb.Contar("vales"));
        // Todos os fluxos pela sombra (uma troca de cada), nenhum pelo caminho de antes enquanto esperava a vez.
        Assert.Equal(amb.Contar("estado_sincronizacao"), amb.Escalar($"select count(*) from log_local where detalhes like '%\"{CodigoOcorrencia.Ressincronizacao.Codigo}\"%'"));
        Assert.Equal(0L, amb.Escalar($"select count(*) from log_local where detalhes like '%\"{CodigoOcorrencia.NuvemRestaurada.Codigo}\"%'"));
        Assert.True(await CargaInicial.LoginLiberadoAsync(amb.Fabrica, Ct));
    }

    [Fact]
    public async Task Pedido_novo_com_a_sombra_do_fluxo_em_andamento_baixa_do_zero_e_o_de_outro_fluxo_nao_mexe_nela()
    {
        using var amb = await AtivadoComCargaAsync([.. Enumerable.Range(0, 4).Select(_ => ("catalogo", "marcas", Marca(Novo(), "MARCA")))]);
        amb.Sombra.LimitePagina = 1;
        amb.Sombra.PaginasPorCiclo = 2;
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'catalogo'");
        var primeira = await amb.Sombra.ExecutarAsync("catalogo", Ct);
        Assert.Equal(DesfechoSombra.EmAndamento, primeira.Desfecho);

        // O pedido de outro fluxo não toca na sombra do catálogo.
        amb.Api.Comandar(TiposComando.RessincronizarFluxo, new JsonObject { ["fluxo"] = "pessoas" });
        await amb.Comandos.ProcessarAsync([.. amb.Api.Comandos], Ct);
        Assert.Equal(primeira.Cursor, (await SombraRessincronizacao.LerAsync(amb.Fabrica.CaminhoBanco, Ct))!.Cursor);

        // O pedido novo do catálogo (uma migração da nuvem, F3-B67): a sombra que já tinha baixado parte sai.
        amb.Api.Comandos.Clear();
        amb.Api.Comandar(TiposComando.RessincronizarFluxo, new JsonObject { ["fluxo"] = "catalogo" });
        Assert.Equal("executado", Assert.Single(await amb.Comandos.ProcessarAsync([.. amb.Api.Comandos], Ct)).Status);
        Assert.False(File.Exists(SombraRessincronizacao.Caminho(amb.Fabrica.CaminhoBanco)));

        var pullsAntes = Pulls(amb.Api).Count;
        amb.Sombra.PaginasPorCiclo = 50;
        Assert.Equal(DesfechoSombra.Trocada, (await amb.Sombra.ExecutarAsync("catalogo", Ct)).Desfecho);
        Assert.Equal(0L, Pulls(amb.Api).Skip(pullsAntes).First().Desde);
    }

    [Fact]
    public async Task Pessoa_sem_relevancia_com_venda_em_curso_fica_na_troca_e_a_outra_sai()
    {
        var (comVenda, semVenda) = (Novo(), Novo());
        using var amb = await AtivadoComCargaAsync(
            ("pessoas", "pessoas_relevancia_loja", Relevancia(comVenda)),
            ("pessoas", "pessoas_relevancia_loja", Relevancia(semVenda)),
            ("pessoas", "pessoas", Pessoa(comVenda, "CLIENTE COM VENDA")),
            ("pessoas", "pessoas", Pessoa(semVenda, "CLIENTE SEM VENDA")),
            ("pessoas", "pessoas_categorias", new JsonObject { ["id"] = Novo(), ["pessoa_id"] = comVenda, ["categoria"] = "cliente" }));
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            db.Vendas.Add(new VendaRegistro
            {
                Id = Guid.CreateVersion7(),
                Numero = 101,
                NumeroExibicao = "2-101",
                LojaId = ApiFalsa.LojaId,
                CaixaId = ApiFalsa.CaixaId,
                NumeroCaixa = 2,
                OperadorId = Guid.CreateVersion7(),
                ClienteId = Guid.Parse(comVenda),
                Status = "suspensa",
                CriadoEm = amb.Relogio.Agora,
                AtualizadoEm = amb.Relogio.Agora,
            });
            await db.SaveChangesAsync(Ct);
        }

        // As duas perderam a relevância desta loja no ERP: o fluxo não as manda mais.
        amb.Api.Nuvem.RemoveAll(l => (string?)l.Linha["id"] == comVenda || (string?)l.Linha["id"] == semVenda || (string?)l.Linha["pessoa_id"] == comVenda
            || (string?)l.Linha["pessoa_id"] == semVenda);
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'pessoas'");

        var r = await amb.Sombra.ExecutarAsync("pessoas", Ct);

        Assert.Equal(DesfechoSombra.Trocada, r.Desfecho);
        // A de venda em curso fica, com as filhas (como na purga, MD 3.5.4); a outra sai.
        Assert.Equal("CLIENTE COM VENDA", amb.Escalar($"select nome from pessoas where id = '{comVenda}'"));
        Assert.Equal((1L, 1L), ((long)amb.Escalar($"select count(*) from pessoas_categorias where pessoa_id = '{comVenda}'")!,
            (long)amb.Escalar($"select count(*) from pessoas_relevancia_loja where pessoa_id = '{comVenda}'")!));
        Assert.Equal(0L, amb.Escalar($"select count(*) from pessoas where id = '{semVenda}'"));
        Assert.Equal(0L, amb.Escalar($"select count(*) from pessoas_relevancia_loja where pessoa_id = '{semVenda}'"));
    }

    [Fact]
    public async Task Vale_no_pagamento_da_venda_em_curso_fica_na_troca_mesmo_fora_da_nuvem()
    {
        var (noPagamento, solto) = (Novo(), Novo());
        using var amb = await AtivadoComCargaAsync(("pessoas", "vales", Vale(noPagamento, 1, "50.00")), ("pessoas", "vales", Vale(solto, 2, "50.00")));
        var venda = new VendaRegistro
        {
            Id = Guid.CreateVersion7(),
            Numero = 102,
            NumeroExibicao = "2-102",
            LojaId = ApiFalsa.LojaId,
            CaixaId = ApiFalsa.CaixaId,
            NumeroCaixa = 2,
            OperadorId = Guid.CreateVersion7(),
            Status = "em_pagamento",
            CriadoEm = amb.Relogio.Agora,
            AtualizadoEm = amb.Relogio.Agora,
        };
        venda.Pagamentos.Add(new PagamentoVendaRegistro
        {
            Id = Guid.CreateVersion7(),
            VendaId = venda.Id,
            Sequencia = 1,
            FormaPagamentoId = Guid.CreateVersion7(),
            DescricaoForma = "VALE",
            MeioPagamentoFiscal = "99",
            TipoForma = "vale",
            Valor = 20.00m,
            ValeId = Guid.Parse(noPagamento),
            CriadoEm = amb.Relogio.Agora,
            AtualizadoEm = amb.Relogio.Agora,
        });
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            db.Vendas.Add(venda);
            await db.SaveChangesAsync(Ct);
        }

        // Os dois saíram do filtro da nuvem (a janela de 90 dias, outro dono): o do pagamento em curso fica para a venda fechar.
        amb.Api.Nuvem.RemoveAll(l => l.Tabela == "vales");
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'pessoas'");

        var r = await amb.Sombra.ExecutarAsync("pessoas", Ct);

        Assert.Equal(DesfechoSombra.Trocada, r.Desfecho);
        Assert.Equal((1L, 0L), ((long)amb.Escalar($"select count(*) from vales where id = '{noPagamento}'")!,
            (long)amb.Escalar($"select count(*) from vales where id = '{solto}'")!));
    }

    [Fact]
    public async Task Nuvem_restaurada_pela_sombra_deixa_o_vale_com_movimento_pendente_descontado_depois_da_confirmacao()
    {
        var vale = Novo();
        using var amb = await AtivadoComCargaAsync(("pessoas", "vales", Vale(vale, 1, "50.00")));
        var vales = new RepositorioVales(amb.Fabrica, amb.Relogio);
        var naNuvem = (long)amb.Escalar($"select versao from vales where id = '{vale}'")!;
        // Antes do backup o caixa tinha baixado o vale na versão 6000 (saldo 50,00); usou 20,00 e o evento não subiu.
        Executar(amb, $"update vales set versao = 6000 where id = '{vale}'; update estado_sincronizacao set cursor = 6000 where fluxo = 'pessoas'");
        var evento = InserirEvento(amb, "venda.finalizada", "venda", Novo());
        InserirMovimento(amb, vale, evento, -2000);
        // Uma adiada de antes do backup, com a versão alta: barraria a restaurada.
        Executar(amb, $"insert into alteracoes_adiadas (tabela, registro_id, versao, linha, criado_em) values ('vales', '{vale}', 5500, '{Vale(vale, 1, "10.00").ToJsonString()}', '{DataHoraUtcTexto.Formatar(amb.Relogio.Agora)}')");
        Assert.Equal(30.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));

        // A nuvem voltou de um backup (o teto abaixo do cursor, ou o pos-restauracao): a marca vai pela sombra.
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'pessoas'");
        var r = await amb.Sombra.ExecutarAsync("pessoas", Ct);

        Assert.Equal(DesfechoSombra.Trocada, r.Desfecho);
        Assert.True(r.Cursor < 6000, $"cursor {r.Cursor}");
        // A marca -cursor do F3-B71 na linha preservada e a versão da sombra (menor) adiada no lugar da de antes do backup.
        Assert.Equal((1L, 1L), (r.Troca!.Preservadas, r.Troca.Marcadas));
        Assert.Equal(-6000L, amb.Escalar($"select versao from vales where id = '{vale}'"));
        Assert.Equal(naNuvem, amb.Escalar($"select versao from alteracoes_adiadas where tabela = 'vales' and registro_id = '{vale}'"));
        Assert.Equal(30.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));

        // O push confirma com a versão baixa da nuvem restaurada: o uso continua descontado.
        var (versaoNuvem, fim) = (r.Cursor + 1, r.Cursor + 2);
        Executar(amb, $"update eventos_saida set status = 'confirmado', versao_nuvem = {versaoNuvem}, versao_nuvem_fim = {fim} where id = '{evento}'");
        Assert.Equal(30.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));

        // A linha da nuvem com o desconto desce e entra (versão acima da marca): o movimento passa a refletido nela.
        await amb.Aplicador.AplicarAsync(Pagina("pessoas", fim, ("vales", fim, Vale(vale, 1, "30.00"))), ct: Ct);
        Assert.Equal((3000L, fim), (Saldo(amb, vale), (long)amb.Escalar($"select versao from vales where id = '{vale}'")!));
        Assert.Equal(30.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));
        Assert.Equal(0L, amb.Contar("alteracoes_adiadas"));
    }

    [Fact]
    public async Task Nuvem_restaurada_pela_sombra_deixa_o_orcamento_convertido_entrar_quando_o_evento_sobe()
    {
        var (orcamento, item) = (Novo(), Novo());
        using var amb = await AtivadoComCargaAsync(
            ("operacao", "orcamentos", OrcamentosPullTests.Orcamento(orcamento, "aberto", "restaurado")),
            ("operacao", "itens_orcamento", OrcamentosPullTests.Item(item, orcamento, "3.000")));
        Executar(amb, "update orcamentos set versao = 6001; update itens_orcamento set versao = 6002, quantidade = 2000; "
            + "update estado_sincronizacao set cursor = 6002 where fluxo = 'operacao'");
        var evento = InserirEvento(amb, "orcamento.convertido", "orcamento", orcamento);
        Executar(amb, $"update orcamentos set status = 'convertido' where id = '{orcamento}'");
        Executar(amb, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'operacao'");

        var r = await amb.Sombra.ExecutarAsync("operacao", Ct);

        Assert.Equal(DesfechoSombra.Trocada, r.Desfecho);
        Assert.Equal((2L, 2L, 2L), (r.Troca!.Preservadas, r.Troca.Adiadas, r.Troca.Marcadas));
        Assert.Equal(("convertido", -6002L, -6002L), ((string)amb.Escalar($"select status from orcamentos where id = '{orcamento}'")!,
            (long)amb.Escalar($"select versao from orcamentos where id = '{orcamento}'")!, (long)amb.Escalar($"select versao from itens_orcamento where id = '{item}'")!));

        // O evento subiu: as adiadas (a nuvem restaurada) entram, acima da marca.
        Executar(amb, $"update eventos_saida set status = 'confirmado', versao_nuvem = {r.Cursor + 1}, versao_nuvem_fim = {r.Cursor + 1} where id = '{evento}'");
        await amb.Aplicador.AplicarAsync(PaginaVazia("operacao", r.Cursor), ct: Ct);
        Assert.Equal(("aberto", 3000L), ((string)amb.Escalar($"select status from orcamentos where id = '{orcamento}'")!,
            (long)amb.Escalar($"select quantidade from itens_orcamento where id = '{item}'")!));
        Assert.Equal(0L, amb.Contar("alteracoes_adiadas"));
    }

    // -----------------------------------------------------------------------------------------------------------------

    private static Core.Produtos.ProdutoResolvido Item(string nome, decimal preco) =>
        new(new Core.Produtos.ProdutoVenda(Guid.CreateVersion7(), 1, null, nome, "UN", preco));

    private static async Task<(RepositorioVendas Repo, Venda Venda)> VendaEmAndamentoAsync(AmbienteSync amb)
    {
        var agora = amb.Relogio.Agora;
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            db.SessoesCaixa.Add(new SessaoCaixaRegistro
            {
                Id = Sessao,
                LojaId = ApiFalsa.LojaId,
                CaixaId = ApiFalsa.CaixaId,
                NumeroCaixa = 2,
                TerminalId = Guid.CreateVersion7(),
                OperadorId = Guid.CreateVersion7(),
                DiaOperacional = DateOnly.FromDateTime(agora.UtcDateTime),
                AbertaEm = agora,
                FundoTroco = 0m,
            });
            await db.SaveChangesAsync(Ct);
        }

        var repo = new RepositorioVendas(amb.Fabrica, amb.Relogio);
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(Ct),
            new ContextoVenda(Guid.CreateVersion7(), ApiFalsa.LojaId, 1, ApiFalsa.CaixaId, 2, Sessao), Guid.CreateVersion7(), agora);
        venda.AdicionarItem(Item("REFRIGERANTE 2L", 2.00m), 1m, null, agora);
        await repo.SalvarEmAndamentoAsync(venda, ct: Ct);
        return (repo, venda);
    }

    private static RespostaPull Pagina(string fluxo, long novoCursor, params (string Tabela, long Versao, JsonObject Linha)[] linhas) =>
        new(fluxo, 0, novoCursor, TemMais: false, CursorTeto: novoCursor, "2026-12-30T12:00:00.000Z",
            [.. linhas.Select(l => new AlteracaoPull(l.Tabela, l.Versao, JsonSerializer.SerializeToElement(l.Linha)))]);

    private static JsonObject Pessoa(string id, string nome) => new()
    {
        ["id"] = id,
        ["nome"] = nome,
        ["tipo"] = "PF",
        ["senha_hash"] = "$argon2id$v=19$m=19456,t=2,p=1$ZmljdGljaW8$ZmljdGljaW9oYXNo",
    };

    private static JsonObject Relevancia(string pessoa) => new()
    {
        ["id"] = Novo(),
        ["pessoa_id"] = pessoa,
        ["loja_id"] = null,
        ["motivo"] = "manual",
        ["ultima_ocorrencia_em"] = DatasVale.Atualizado,
        ["excluido_em"] = null,
    };

    private static RespostaPull PaginaVazia(string fluxo, long cursor) =>
        new(fluxo, cursor, cursor, TemMais: false, CursorTeto: cursor, "2026-12-30T12:00:00.000Z", []);

    private static long Saldo(AmbienteSync amb, string vale) => (long)amb.Escalar($"select saldo from vales where id = '{vale}'")!;

    private static string InserirEvento(AmbienteSync amb, string tipo, string agregadoTipo, string agregadoId)
    {
        var id = Novo();
        var agora = DataHoraUtcTexto.Formatar(amb.Relogio.Agora);
        Executar(amb, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, criado_em, "
            + $"payload, payload_sha256, status, tentativas, dependencias) values ('{id}', {100 + Interlocked.Increment(ref _sequencia)}, '{tipo}', 1, "
            + $"'{agregadoTipo}', '{agregadoId}', '{agora}', '{agora}', '{{}}', '{new string('0', 64)}', 'pendente', 0, '[]')");
        return id;
    }

    private static void InserirMovimento(AmbienteSync amb, string vale, string evento, long valorCentavos)
    {
        var agora = DataHoraUtcTexto.Formatar(amb.Relogio.Agora);
        Executar(amb, "insert into movimentos_vale (id, vale_id, tipo, valor, ocorrido_em, evento_id, criado_em, atualizado_em, versao) values "
            + $"('{Novo()}', '{vale}', 'utilizacao', {valorCentavos}, '{agora}', '{evento}', '{agora}', '{agora}', 0)");
    }

    /// <summary>Os pulls recebidos pela API falsa, em ordem (fluxo e <c>desde</c>), lidos sob a trava do ciclo.</summary>
    private static List<(string Fluxo, long Desde)> Pulls(ApiFalsa api)
    {
        ApiFalsa.Envio[] envios;
        lock (api.Envios)
        {
            envios = [.. api.Envios];
        }

        return [.. envios.Where(e => e.Rota.EndsWith("/sync/pull", StringComparison.Ordinal)).Select(e =>
        {
            var q = System.Web.HttpUtility.ParseQueryString(e.Consulta);
            return (q["fluxo"]!, long.Parse(q["desde"]!, System.Globalization.CultureInfo.InvariantCulture));
        })];
    }

    private static string Linhas(AmbienteSync amb, string sql)
    {
        using var conexao = new Microsoft.Data.Sqlite.SqliteConnection(amb.Fabrica.StringConexao);
        conexao.Open();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        using var leitor = cmd.ExecuteReader();
        var linhas = new List<string>();
        while (leitor.Read())
        {
            linhas.Add(Convert.ToString(leitor.GetValue(0), System.Globalization.CultureInfo.InvariantCulture)!);
        }

        return string.Join(';', linhas);
    }

    private static string Novo() => Guid.CreateVersion7().ToString("D");

    private static void Executar(AmbienteSync amb, string sql)
    {
        using var conexao = new Microsoft.Data.Sqlite.SqliteConnection(amb.Fabrica.StringConexao);
        conexao.Open();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }
}
