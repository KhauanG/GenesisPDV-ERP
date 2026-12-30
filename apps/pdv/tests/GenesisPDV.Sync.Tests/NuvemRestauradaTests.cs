using System.Text.Json;
using System.Text.Json.Nodes;
using GenesisPDV.Core.Vales;
using GenesisPDV.Data.Convencoes;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Protocolo;
using GenesisPDV.Sync.Pull;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// O banco da nuvem restaurado (F3-B71; SYNC 6.3, 22.5; README › decisão 142): o teto abaixo do cursor marca
/// <c>ressincronizar = 1</c>, e a marca é atendida no próprio caixa, sem o suporte: a <c>versao</c> local das tabelas do
/// fluxo vira <c>-cursor</c> (decisão 143), fora o que foi criado aqui e o que tem evento pendente, cursor 0, e a nuvem
/// vence no pull seguinte; o evento já confirmado continua refletido na linha que a nuvem não manda de novo.
/// </summary>
public sealed class NuvemRestauradaTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static RespostaPull Pagina(string fluxo, long novoCursor, params (string Tabela, long Versao, JsonObject Linha)[] linhas) =>
        new(fluxo, 0, novoCursor, TemMais: false, CursorTeto: novoCursor, "2026-12-29T12:00:00.000Z",
            [.. linhas.Select(l => new AlteracaoPull(l.Tabela, l.Versao, JsonSerializer.SerializeToElement(l.Linha)))]);

    private static JsonObject Vale(string id, int sequencia) => new()
    {
        ["id"] = id,
        ["codigo"] = CodigoVale.MontarVale(1, 1, sequencia),
        ["tipo"] = "vale_troca",
        ["pessoa_id"] = null,
        ["loja_emissao_id"] = "01a187c0-0000-7000-8000-0000000000a1",
        ["terminal_emissao_id"] = null,
        ["valor_original"] = "50.00",
        ["saldo"] = "50.00",
        ["validade"] = DatasVale.Validade,
        ["status"] = "ativo",
        ["origem_tipo"] = "manual",
        ["origem_id"] = null,
        ["conferencia_hash"] = null,
        ["emitido_em"] = DatasVale.Emitido,
        ["emitido_por_id"] = "01a187c0-0000-7000-8000-0000000000a2",
        ["cancelado_em"] = null,
        ["cancelado_por_id"] = null,
        ["motivo_cancelamento"] = null,
        ["criado_em"] = DatasVale.Emitido,
        ["atualizado_em"] = DatasVale.Atualizado,
        ["excluido_em"] = null,
    };

    private static JsonObject Marca(string id, string descricao) => new() { ["id"] = id, ["descricao"] = descricao, ["excluido_em"] = null };

    [Fact]
    public async Task Marca_atendida_marca_a_versao_do_fluxo_e_preserva_o_criado_aqui_e_o_pendente_das_tabelas_sem_adiamento()
    {
        using var amb = await AmbienteSync.CriarAsync();
        var (livre, comMovimento, doCaixa, proprio) = (Novo(), Novo(), Novo(), Novo());
        await amb.Aplicador.AplicarAsync(Pagina("pessoas", 40, ("vales", 10, Vale(livre, 1)), ("vales", 20, Vale(comMovimento, 2)), ("vales", 30, Vale(doCaixa, 3)), ("vales", 40, Vale(proprio, 4))), ct: Ct);
        var (marca, marcaPendente, marcaConfirmada) = (Novo(), Novo(), Novo());
        await amb.Aplicador.AplicarAsync(Pagina("catalogo", 52, ("marcas", 50, Marca(marca, "MARCA")), ("marcas", 51, Marca(marcaPendente, "PENDENTE")), ("marcas", 52, Marca(marcaConfirmada, "CONFIRMADA"))), ct: Ct);

        // Vales (tabela com adiamento): o emitido aqui (criado_localmente) segue como está; o com um movimento cujo evento
        // ainda não subiu e o com um evento pendente do próprio vale ganham a marca também (o adiamento segura a linha da nuvem). A
        // linha adiada de antes (versão da nuvem de antes do backup) é descartada.
        Executar(amb, $"update vales set criado_localmente = 1 where id = '{doCaixa}'");
        var evento = InserirEvento(amb, "venda.finalizada", "venda", Novo(), "pendente");
        InserirMovimento(amb, comMovimento, evento, -2000);
        InserirEvento(amb, "vale.cancelado", "vale", proprio, "pendente");
        Executar(amb, "insert into alteracoes_adiadas (tabela, registro_id, versao, linha, criado_em) values "
            + $"('vales', '{comMovimento}', 25, '{Vale(comMovimento, 2).ToJsonString()}', '{DataHoraUtcTexto.Formatar(amb.Relogio.Agora)}')");
        // Marcas (sem adiamento): a com evento pendente do próprio agregado fica com a versão; o evento já confirmado e um
        // evento pendente de outro agregado não seguram nada.
        InserirEvento(amb, "marca.teste", "marca", marcaPendente, "pendente");
        InserirEvento(amb, "marca.teste", "marca", marcaConfirmada, "confirmado");

        // Sem a marca, não faz nada.
        Assert.Null(await amb.Aplicador.AtenderRessincronizacaoAsync("pessoas", Ct));
        Assert.Equal(40L, amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'pessoas'"));

        await amb.Aplicador.RegistrarErroAsync("pessoas", "A nuvem devolveu um teto menor que o cursor local (banco restaurado?).", Ct, ressincronizar: true);
        Assert.Equal(3L, await amb.Aplicador.AtenderRessincronizacaoAsync("pessoas", Ct));

        Assert.Equal((-40L, -40L, 30L, -40L), (Versao(amb, "vales", livre), Versao(amb, "vales", comMovimento), Versao(amb, "vales", doCaixa), Versao(amb, "vales", proprio)));
        Assert.Equal(0L, amb.Contar("alteracoes_adiadas"));
        // Outro fluxo não muda.
        Assert.Equal(50L, Versao(amb, "marcas", marca));
        Assert.Equal(52L, amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'"));
        Assert.Equal(
            (0L, 0L, (object)DBNull.Value),
            ((long)amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'pessoas'")!,
             (long)amb.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'pessoas'")!,
             amb.Escalar("select ultimo_erro from estado_sincronizacao where fluxo = 'pessoas'")!));
        var detalhes = (string)amb.Escalar($"select detalhes from log_local where detalhes like '%\"{CodigoOcorrencia.NuvemRestaurada.Codigo}\"%'")!;
        var json = JsonNode.Parse(detalhes)!;
        Assert.Equal(
            ("pessoas", 40L, 3L, 1L),
            (json["fluxo"]!.GetValue<string>(), json["cursor_anterior"]!.GetValue<long>(), json["linhas_zeradas"]!.GetValue<long>(), json["adiadas_descartadas"]!.GetValue<long>()));
        Assert.Equal("sync", amb.Escalar($"select origem from log_local where detalhes like '%\"{CodigoOcorrencia.NuvemRestaurada.Codigo}\"%'"));

        // Atendida, a marca não se repete.
        Assert.Null(await amb.Aplicador.AtenderRessincronizacaoAsync("pessoas", Ct));
        Assert.Equal(1L, amb.Escalar($"select count(*) from log_local where detalhes like '%\"{CodigoOcorrencia.NuvemRestaurada.Codigo}\"%'"));

        await amb.Aplicador.RegistrarErroAsync("catalogo", "teto menor", Ct, ressincronizar: true);
        Assert.Equal(2L, await amb.Aplicador.AtenderRessincronizacaoAsync("catalogo", Ct));
        Assert.Equal((-52L, 51L, -52L), (Versao(amb, "marcas", marca), Versao(amb, "marcas", marcaPendente), Versao(amb, "marcas", marcaConfirmada)));

        // Uma segunda ressincronização com o cursor menor (a nuvem restaurada de novo antes de a linha descer) não perde o
        // cursor maior da marca; com um cursor maior, a marca acompanha.
        Executar(amb, "update estado_sincronizacao set cursor = 30 where fluxo = 'catalogo'");
        await amb.Aplicador.RegistrarErroAsync("catalogo", "teto menor", Ct, ressincronizar: true);
        Assert.Equal(0L, await amb.Aplicador.AtenderRessincronizacaoAsync("catalogo", Ct));
        Assert.Equal(-52L, Versao(amb, "marcas", marca));
        Executar(amb, "update estado_sincronizacao set cursor = 70 where fluxo = 'catalogo'");
        await amb.Aplicador.RegistrarErroAsync("catalogo", "teto menor", Ct, ressincronizar: true);
        Assert.Equal(2L, await amb.Aplicador.AtenderRessincronizacaoAsync("catalogo", Ct));
        Assert.Equal((-70L, 51L, -70L), (Versao(amb, "marcas", marca), Versao(amb, "marcas", marcaPendente), Versao(amb, "marcas", marcaConfirmada)));
    }

    [Fact]
    public async Task Orcamento_com_evento_pendente_ganha_a_marca_e_a_nuvem_restaurada_entra_quando_o_evento_sobe()
    {
        using var amb = await AmbienteSync.CriarAsync();
        var (orcamento, item, outro, itemOutro) = (Novo(), Novo(), Novo(), Novo());
        await amb.Aplicador.AplicarAsync(
            Pagina("operacao", 6004,
                ("orcamentos", 6001, OrcamentosPullTests.Orcamento(orcamento, "aberto", "antes do backup")),
                ("itens_orcamento", 6002, OrcamentosPullTests.Item(item, orcamento, "2.000")),
                ("orcamentos", 6003, OrcamentosPullTests.Orcamento(outro, "aberto", "outro")),
                ("itens_orcamento", 6004, OrcamentosPullTests.Item(itemOutro, outro, "1.000"))),
            ct: Ct);
        // O caixa converteu o orçamento e o evento ainda não subiu.
        var evento = InserirEvento(amb, "orcamento.convertido", "orcamento", orcamento, "pendente");
        Executar(amb, $"update orcamentos set status = 'convertido' where id = '{orcamento}'");

        await amb.Aplicador.RegistrarErroAsync("operacao", "teto menor", Ct, ressincronizar: true);
        Assert.Equal(4L, await amb.Aplicador.AtenderRessincronizacaoAsync("operacao", Ct));
        Assert.Equal(0L, amb.Escalar("select (select count(*) from orcamentos where versao <> -6004) + (select count(*) from itens_orcamento where versao <> -6004)"));

        // A nuvem restaurada manda o orçamento ainda aberto (versão abaixo da de antes do backup): o adiamento segura as
        // linhas do convertido enquanto o evento não sobe; as do outro entram.
        await amb.Aplicador.AplicarAsync(
            Pagina("operacao", 5004,
                ("orcamentos", 5001, OrcamentosPullTests.Orcamento(orcamento, "aberto", "restaurado")),
                ("itens_orcamento", 5002, OrcamentosPullTests.Item(item, orcamento, "3.000")),
                ("orcamentos", 5003, OrcamentosPullTests.Orcamento(outro, "aberto", "outro restaurado")),
                ("itens_orcamento", 5004, OrcamentosPullTests.Item(itemOutro, outro, "4.000"))),
            ct: Ct);
        Assert.Equal(("convertido", 2000L, 2L), ((string)amb.Escalar($"select status from orcamentos where id = '{orcamento}'")!, (long)amb.Escalar($"select quantidade from itens_orcamento where id = '{item}'")!, amb.Contar("alteracoes_adiadas")));
        Assert.Equal(("outro restaurado", 4000L), ((string)amb.Escalar($"select observacoes from orcamentos where id = '{outro}'")!, (long)amb.Escalar($"select quantidade from itens_orcamento where id = '{itemOutro}'")!));

        // O evento subiu: as adiadas entram (versão acima da marca) e a nuvem vence; a linha nova seguinte também.
        Executar(amb, $"update eventos_saida set status = 'confirmado', versao_nuvem = 5005, versao_nuvem_fim = 5005 where id = '{evento}'");
        await amb.Aplicador.AplicarAsync(Pagina("operacao", 5006, ("orcamentos", 5006, OrcamentosPullTests.Orcamento(orcamento, "convertido", "convertido na nuvem"))), ct: Ct);
        Assert.Equal(("convertido na nuvem", 5006L), ((string)amb.Escalar($"select observacoes from orcamentos where id = '{orcamento}'")!, Versao(amb, "orcamentos", orcamento)));
        Assert.Equal((3000L, 5002L), ((long)amb.Escalar($"select quantidade from itens_orcamento where id = '{item}'")!, Versao(amb, "itens_orcamento", item)));
        Assert.Equal(0L, amb.Contar("alteracoes_adiadas"));
    }

    [Fact]
    public async Task Vale_com_movimento_pendente_continua_descontado_depois_que_a_nuvem_restaurada_confirma_com_versao_baixa()
    {
        using var amb = await AmbienteSync.CriarAsync();
        var vales = new RepositorioVales(amb.Fabrica, amb.Relogio);
        var vale = Novo();
        // Antes do backup o caixa baixou o vale na versão 6000 (saldo 50,00); ontem usou 20,00 e o evento não subiu.
        await amb.Aplicador.AplicarAsync(Pagina("pessoas", 6000, ("vales", 6000, Vale(vale, 1))), ct: Ct);
        var evento = InserirEvento(amb, "venda.finalizada", "venda", Novo(), "pendente");
        InserirMovimento(amb, vale, evento, -2000);
        Assert.Equal(30.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));

        // A nuvem voltou de um backup (seq em 5000) sem o pos-restauracao: a marca é atendida e o fluxo baixa do zero.
        await amb.Aplicador.RegistrarErroAsync("pessoas", "teto menor", Ct, ressincronizar: true);
        Assert.Equal(1L, await amb.Aplicador.AtenderRessincronizacaoAsync("pessoas", Ct));
        Assert.Equal(-6000L, Versao(amb, "vales", vale));
        await amb.Aplicador.AplicarAsync(Pagina("pessoas", 5000, ("vales", 4000, Vale(vale, 1))), ct: Ct);
        Assert.Equal(1L, amb.Contar("alteracoes_adiadas"));
        Assert.Equal(30.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));

        // O push confirma: a nuvem restaurada dá ao evento a versão 5001 (abaixo dos 6000 de antes) e grava o vale em 5002.
        // O movimento ainda conta (nem a linha nem o cursor passaram dele): o saldo segue descontado.
        Executar(amb, $"update eventos_saida set status = 'confirmado', versao_nuvem = 5001, versao_nuvem_fim = 5002 where id = '{evento}'");
        Assert.Equal(30.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));

        // A linha da nuvem com o desconto desce e entra (versão acima da marca): o movimento passa a refletido nela.
        var comDesconto = Vale(vale, 1);
        comDesconto["saldo"] = "30.00";
        await amb.Aplicador.AplicarAsync(Pagina("pessoas", 5002, ("vales", 5002, comDesconto)), ct: Ct);
        Assert.Equal((3000L, 5002L), ((long)amb.Escalar($"select saldo from vales where id = '{vale}'")!, Versao(amb, "vales", vale)));
        Assert.Equal(30.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));
        Assert.Equal(0L, amb.Contar("alteracoes_adiadas"));
    }

    [Fact]
    public async Task Vale_emitido_aqui_e_ja_confirmado_que_a_nuvem_restaurada_perdeu_nao_volta_a_contar_a_emissao_e_o_uso()
    {
        using var amb = await AmbienteSync.CriarAsync();
        var vales = new RepositorioVales(amb.Fabrica, amb.Relogio);
        var (vale, outro) = (Novo(), Novo());
        // Depois do backup (a nuvem em 5000), o caixa emitiu um vale de troca de 100,00 (confirmado em 6000–6001) e usou
        // 30,00 dele (6100–6101); a linha da nuvem com o saldo 70,00 desceu na 6101 e o cursor está em 6200.
        var emitido = Vale(vale, 1);
        (emitido["valor_original"], emitido["saldo"]) = ("100.00", "70.00");
        await amb.Aplicador.AplicarAsync(Pagina("pessoas", 6200, ("vales", 6101, emitido)), ct: Ct);
        InserirMovimento(amb, vale, EventoConfirmado(amb, "vale.emitido", "vale", vale, 6000, 6001), 10000, "emissao");
        InserirMovimento(amb, vale, EventoConfirmado(amb, "venda.finalizada", "venda", Novo(), 6100, 6101), -3000);
        Assert.Equal(70.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));

        // A nuvem volta do backup (sem o vale) e o caixa atende a marca: a linha fica com a marca -6200 e o pull do zero
        // não a manda de novo. O estimado continua 70,00 (com a versão 0 e o cursor 0, seriam 70 + 100 - 30 = 140,00).
        await amb.Aplicador.RegistrarErroAsync("pessoas", "teto menor", Ct, ressincronizar: true);
        Assert.Equal(1L, await amb.Aplicador.AtenderRessincronizacaoAsync("pessoas", Ct));
        Assert.Equal(-6200L, Versao(amb, "vales", vale));
        Assert.Equal(70.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));
        await amb.Aplicador.AplicarAsync(Pagina("pessoas", 5000, ("vales", 4000, Vale(outro, 2))), ct: Ct);
        Assert.Equal(5000L, amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'pessoas'"));
        Assert.Equal(70.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));

        // Um vale que a nuvem tem, mas sem o uso de depois do backup: o caixa tinha o saldo 30,00 (na 6261, depois do uso
        // de 20,00 em 6260–6261); a linha da nuvem restaurada (50,00 na 4500) vence e o uso, que ela perdeu, volta a contar
        // (a regra de sempre: nem a linha nem o cursor passaram dele).
        var naNuvem = Novo();
        var usado = Vale(naNuvem, 3);
        usado["saldo"] = "30.00";
        await amb.Aplicador.AplicarAsync(Pagina("pessoas", 6300, ("vales", 6261, usado)), ct: Ct);
        InserirMovimento(amb, naNuvem, EventoConfirmado(amb, "venda.finalizada", "venda", Novo(), 6260, 6261), -2000);
        Assert.Equal(30.00m, await vales.SaldoEstimadoAsync(Guid.Parse(naNuvem), Ct));
        await amb.Aplicador.RegistrarErroAsync("pessoas", "teto menor", Ct, ressincronizar: true);
        await amb.Aplicador.AtenderRessincronizacaoAsync("pessoas", Ct);
        Assert.Equal((-6300L, -6300L), (Versao(amb, "vales", vale), Versao(amb, "vales", naNuvem)));
        Assert.Equal(30.00m, await vales.SaldoEstimadoAsync(Guid.Parse(naNuvem), Ct));
        await amb.Aplicador.AplicarAsync(Pagina("pessoas", 5000, ("vales", 4500, Vale(naNuvem, 3))), ct: Ct);
        Assert.Equal(4500L, Versao(amb, "vales", naNuvem));
        Assert.Equal(30.00m, await vales.SaldoEstimadoAsync(Guid.Parse(naNuvem), Ct));
        Assert.Equal(70.00m, await vales.SaldoEstimadoAsync(Guid.Parse(vale), Ct));
    }

    /// <summary>
    /// Com a sombra (F3-B68, desde a 0.17.0) e sem ela (o caminho do F3-B71, que fica para o caixa sem a sombra): o
    /// resultado é o mesmo (a nuvem restaurada vence, no mesmo ciclo); muda a ocorrência.
    /// </summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Ciclo_com_o_teto_abaixo_do_cursor_baixa_tudo_de_novo_no_mesmo_ciclo_e_a_nuvem_restaurada_vence(bool comSombra)
    {
        using var amb = await AmbienteSync.CriarAsync();
        // Intervalo alto: o ciclo seguinte não vem durante o teste, só o do SincronizarAgora (o atendimento é no mesmo ciclo).
        amb.Api.IntervaloS = 3600;
        Assert.True((await amb.AtivarAsync()).Ativado);
        amb.Api.PublicarLojaECaixa();
        var marca = Novo();
        var antes = amb.Api.Publicar("catalogo", "marcas", Marca(marca, "MARCA DO BACKUP"));
        var outra = Novo();
        amb.Api.Publicar("catalogo", "marcas", Marca(outra, "OUTRA"));
        await amb.Carga.ExecutarAsync(ct: Ct);
        Assert.True(await CargaInicial.LoginLiberadoAsync(amb.Fabrica, Ct));

        // Depois do backup, o ERP mudou a marca e o caixa baixou a mudança (versão maior que a do backup).
        using var ciclo = amb.CriarCiclo(semSombra: !comSombra);
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        var depois = amb.Api.Publicar("catalogo", "marcas", Marca(marca, "MARCA DEPOIS DO BACKUP"));
        ciclo.Iniciar();
        await AmbienteSync.EsperarAsync(
            () => Descricao(amb, marca) == "MARCA DEPOIS DO BACKUP"
                && (long)amb.Escalar($"select count(*) from estado_sincronizacao where cursor <> {depois}")! == 0,
            "a mudança desceu e o primeiro ciclo passou por todos os fluxos", 20_000);
        Assert.Equal(depois, Versao(amb, "marcas", marca));

        // O banco da nuvem volta do backup sem o db:pos-restauracao: a mudança some, o teto fica abaixo do cursor. O caixa
        // atende a marca sozinho e fica com o que a nuvem tem (o "MARCA DO BACKUP", na versão de antes).
        var pullsAntes = Pulls(amb.Api).Count;
        amb.Api.Nuvem.RemoveAll(l => l.Versao >= depois);
        // O pedido repetido até o ciclo pedir de novo: um "sincronizar agora" que chega no fim do ciclo anterior (depois dos
        // pulls, antes de ele marcar o próximo) se perde, e o intervalo do teste é de uma hora.
        await AmbienteSync.EsperarAsync(
            () =>
            {
                if (Descricao(amb, marca) == "MARCA DO BACKUP")
                {
                    return true;
                }

                if (Pulls(amb.Api).Count == pullsAntes)
                {
                    ciclo.SincronizarAgora();
                }

                return false;
            },
            "a nuvem restaurada venceu", 20_000);
        await AmbienteSync.EsperarAsync(
            () => (long)amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'")! == amb.Api.Nuvem.Max(l => l.Versao),
            "o cursor no teto da nuvem restaurada");
        // Os fluxos depois do catálogo ainda podem estar no meio (marcados e por atender): o ciclo termina sem nenhum. A
        // marca sai na transação da troca, e o arquivo da sombra logo depois do commit: espera-se pelos dois.
        var sombra = Data.Manutencao.SombraRessincronizacao.Caminho(amb.Fabrica.CaminhoBanco);
        await AmbienteSync.EsperarAsync(
            () => (long)amb.Escalar("select count(*) from estado_sincronizacao where ressincronizar = 1 or ultimo_erro is not null")! == 0
                && !File.Exists(sombra),
            "todos os fluxos atendidos, sem marca nem erro, e a sombra apagada", 20_000);
        Assert.Equal(antes, Versao(amb, "marcas", marca));
        Assert.Equal("OUTRA", Descricao(amb, outra));
        var codigo = comSombra ? CodigoOcorrencia.Ressincronizacao : CodigoOcorrencia.NuvemRestaurada;
        Assert.True((long)amb.Escalar($"select count(*) from log_local where detalhes like '%\"{codigo.Codigo}\"%' and detalhes like '%\"catalogo\"%'")! >= 1);
        Assert.Equal(comSombra ? 0L : 1L, amb.Escalar($"select count(*) > 0 from log_local where detalhes like '%\"{CodigoOcorrencia.NuvemRestaurada.Codigo}\"%'"));
        Assert.True(await CargaInicial.LoginLiberadoAsync(amb.Fabrica, Ct));
        // No mesmo ciclo: o pull do cursor antigo (que viu o teto abaixo) e logo o do cursor 0 (o da sombra, com ela).
        var catalogo = Pulls(amb.Api).Skip(pullsAntes).Where(p => p.Fluxo == "catalogo").Select(p => p.Desde).ToList();
        Assert.Equal([depois, 0L], catalogo.Take(2));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Fluxo_que_ja_chega_marcado_e_atendido_no_comeco_do_ciclo(bool comSombra)
    {
        using var amb = await AmbienteSync.CriarAsync();
        amb.Api.IntervaloS = 3600;
        Assert.True((await amb.AtivarAsync()).Ativado);
        amb.Api.PublicarLojaECaixa();
        var marca = Novo();
        var antes = amb.Api.Publicar("catalogo", "marcas", Marca(marca, "MARCA DA NUVEM"));
        await amb.Carga.ExecutarAsync(ct: Ct);
        Assert.True(await CargaInicial.LoginLiberadoAsync(amb.Fabrica, Ct));

        // O caixa saiu da 0.16.0 com o catálogo marcado: a linha local numa versão que a nuvem restaurada não tem, o
        // cursor acima do teto e a marca gravada (a versão antiga só marcava e pulava o fluxo).
        await amb.Aplicador.AplicarAsync(Pagina("catalogo", 9_999, ("marcas", 9_999, Marca(marca, "MARCA DE ANTES DO BACKUP"))), ct: Ct);
        await amb.Aplicador.RegistrarErroAsync("catalogo", "A nuvem devolveu um teto menor que o cursor local (banco restaurado?).", Ct, ressincronizar: true);

        using var ciclo = amb.CriarCiclo(semSombra: !comSombra);
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        var pullsAntes = Pulls(amb.Api).Count;
        ciclo.Iniciar();
        await AmbienteSync.EsperarAsync(() => Descricao(amb, marca) == "MARCA DA NUVEM", "a nuvem restaurada venceu", 20_000);
        await AmbienteSync.EsperarAsync(
            () => (long)amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'")! == amb.Api.Nuvem.Max(l => l.Versao),
            "o cursor no teto da nuvem");
        Assert.Equal(antes, Versao(amb, "marcas", marca));
        Assert.Equal(0L, amb.Escalar("select count(*) from estado_sincronizacao where ressincronizar = 1"));
        var codigo = comSombra ? CodigoOcorrencia.Ressincronizacao : CodigoOcorrencia.NuvemRestaurada;
        var detalhes = JsonNode.Parse((string)amb.Escalar($"select detalhes from log_local where detalhes like '%\"{codigo.Codigo}\"%'")!)!;
        Assert.Equal("catalogo", detalhes["fluxo"]!.GetValue<string>());
        Assert.Equal(comSombra ? amb.Api.Nuvem.Max(l => l.Versao) : 9_999L, detalhes[comSombra ? "cursor" : "cursor_anterior"]!.GetValue<long>());
        // Atendida antes de qualquer página: o primeiro pull do catálogo já é do cursor 0 (nunca o dos 9.999).
        var catalogo = Pulls(amb.Api).Skip(pullsAntes).Where(p => p.Fluxo == "catalogo").Select(p => p.Desde).ToList();
        Assert.Equal(0L, catalogo[0]);
        Assert.DoesNotContain(9_999L, catalogo);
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

    private static string Novo() => Guid.CreateVersion7().ToString("D");

    private static int _sequencia;

    /// <summary>Um evento no outbox, com o agregado e a situação dados; devolve o id.</summary>
    private static string InserirEvento(AmbienteSync amb, string tipo, string agregadoTipo, string agregadoId, string status)
    {
        var id = Novo();
        var agora = DataHoraUtcTexto.Formatar(amb.Relogio.Agora);
        Executar(amb, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, criado_em, "
            + $"payload, payload_sha256, status, tentativas, dependencias) values ('{id}', {Interlocked.Increment(ref _sequencia)}, '{tipo}', 1, "
            + $"'{agregadoTipo}', '{agregadoId}', '{agora}', '{agora}', '{{}}', '{new string('0', 64)}', '{status}', 0, '[]')");
        return id;
    }

    private static void InserirMovimento(AmbienteSync amb, string vale, string evento, long valorCentavos, string tipo = "utilizacao")
    {
        var agora = DataHoraUtcTexto.Formatar(amb.Relogio.Agora);
        Executar(amb, "insert into movimentos_vale (id, vale_id, tipo, valor, ocorrido_em, evento_id, criado_em, atualizado_em, versao) values "
            + $"('{Novo()}', '{vale}', '{tipo}', {valorCentavos}, '{agora}', '{evento}', '{agora}', '{agora}', 0)");
    }

    /// <summary>Um evento confirmado pela nuvem com as versões dadas; devolve o id.</summary>
    private static string EventoConfirmado(AmbienteSync amb, string tipo, string agregadoTipo, string agregadoId, long versaoNuvem, long versaoNuvemFim)
    {
        var id = InserirEvento(amb, tipo, agregadoTipo, agregadoId, "confirmado");
        Executar(amb, $"update eventos_saida set versao_nuvem = {versaoNuvem}, versao_nuvem_fim = {versaoNuvemFim} where id = '{id}'");
        return id;
    }

    private static long Versao(AmbienteSync amb, string tabela, string id) => (long)amb.Escalar($"select versao from {tabela} where id = '{id}'")!;

    private static string? Descricao(AmbienteSync amb, string id) => amb.Escalar($"select descricao from marcas where id = '{id}'") as string;

    private static void Executar(AmbienteSync amb, string sql)
    {
        using var conexao = new Microsoft.Data.Sqlite.SqliteConnection(amb.Fabrica.StringConexao);
        conexao.Open();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }
}
