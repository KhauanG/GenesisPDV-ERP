using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Templates;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Cliente;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// O serviço de sincronização do terminal de demonstração com a internet e a subida da fila programáveis (F3-B73): o
/// "Salvar como orçamento" só roda online, e o <see cref="AoAcordar"/> faz o papel do push (o resultado do evento volta, ou
/// não volta no prazo).
/// </summary>
internal sealed class SincronizacaoDoOrcamento(IServicoSincronizacao real) : IServicoSincronizacao
{
    public bool Online { get; set; } = true;

    /// <summary>O que a fila faz quando acorda (o push dublê); nulo, nada sobe.</summary>
    public Func<Task>? AoAcordar { get; set; }

    public int Acordadas { get; private set; }

    public SituacaoSincronizacao Situacao => real.Situacao with { Online = Online };

    public event EventHandler<SituacaoSincronizacao>? SituacaoAlterada
    {
        add => real.SituacaoAlterada += value;
        remove => real.SituacaoAlterada -= value;
    }

    public event EventHandler<string>? MensagemRecebida
    {
        add => real.MensagemRecebida += value;
        remove => real.MensagemRecebida -= value;
    }

    public Task<ResultadoHandshake> HandshakeAsync(CancellationToken ct = default) => real.HandshakeAsync(ct);

    public void Iniciar() => real.Iniciar();

    public async Task AcordarAsync(CancellationToken ct = default)
    {
        Acordadas++;
        if (AoAcordar is { } subir)
        {
            await subir();
        }
    }

    public void SincronizarAgora() => real.SincronizarAgora();

    public Task DeclararLacunaAsync(Guid autorizadoPorId, string? observacao, CancellationToken ct = default, OrigemLiberacaoLacuna? origem = null) =>
        real.DeclararLacunaAsync(autorizadoPorId, observacao, ct, origem);

    public Task AutorizarRecuperacaoLacunaAsync(Guid autorizadoPorId, CancellationToken ct = default, OrigemLiberacaoLacuna? origem = null) =>
        real.AutorizarRecuperacaoLacunaAsync(autorizadoPorId, ct, origem);
}

/// <summary>
/// "Salvar como orçamento" no caixa (PDV 24.2; F3-B73; README do PDV › decisão 144), no terminal de demonstração com a
/// internet e o push dublês: pelo F9 › Ctrl+S, o diálogo abre com o nome da venda e, no Enter, a venda é encerrada sem venda
/// (nenhum evento de venda; a tela livre; fora do fechamento e da subida, também depois do reinício) e o
/// <c>orcamento.criado_no_caixa</c> vai para o outbox; com o número no prazo, o orçamento sai impresso; sem ele, "número
/// pendente", a lista do F9 o mostra pendente e o Ctrl+P o imprime quando o número chega, sem outro orçamento (com a
/// mensagem do número impresso, e só com uma das permissões de orçamento); com eventos na frente da fila, o número chega no
/// ciclo seguinte e a lista o mostra sem esperar o pull; o recusado pela nuvem fica "Nº recusado" e o descartado sai da
/// lista; na espera do número o Esc não fecha o diálogo. Sem internet, sem a permissão, em pagamento ou com pagamento
/// lançado, recusa e a venda fica como estava. Valores e nomes inventados.
/// </summary>
public class OrcamentoSalvoCaixaTelasTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static Task ConfigurarAsync(AmbienteUi pdv, string chave, string valorJson)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = Guid.CreateVersion7(), Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = chave, Valor = valorJson,
                    CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
            ],
            Ct);
    }

    private static Task HabilitarF9Async(AmbienteUi pdv)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new AtalhoPdvRegistro
                {
                    Id = Guid.CreateVersion7(), LojaId = null, Acao = Core.Atalhos.AcoesAtalho.PedidosOrcamentos, Tecla = "F9", Habilitado = true, Ordem = 4,
                    CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
            ],
            Ct);
    }

    /// <summary>O push dublê: confirma o <c>orcamento.criado_no_caixa</c> com o código que a nuvem devolve.</summary>
    private static async Task ConfirmarAsync(AmbienteUi pdv, int codigo)
    {
        await using var db = Banco(pdv);
        var evento = await db.EventosSaida.SingleAsync(e => e.Tipo == "orcamento.criado_no_caixa", Ct);
        evento.Status = StatusEventoSaida.Confirmado;
        evento.Resultado = $$"""{"orcamento_id":"{{evento.AgregadoId:D}}","codigo":{{codigo}},"ja_existia":false}""";
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>
    /// O push dublê de um evento por vez (o lote parou no primeiro): confirma o mais antigo ainda a subir; o do orçamento com
    /// o código que a nuvem devolve.
    /// </summary>
    private static async Task SubirUmAsync(AmbienteUi pdv, int codigo)
    {
        await using var db = Banco(pdv);
        var evento = await db.EventosSaida.Where(e => e.Status == StatusEventoSaida.Pendente).OrderBy(e => e.SequenciaTerminal).FirstAsync(Ct);
        evento.Status = StatusEventoSaida.Confirmado;
        evento.Resultado = evento.Tipo == "orcamento.criado_no_caixa"
            ? $$"""{"orcamento_id":"{{evento.AgregadoId:D}}","codigo":{{codigo}},"ja_existia":false}"""
            : """{"status":"aplicado"}""";
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>A nuvem recusa o <c>orcamento.criado_no_caixa</c> (o push grava o rejeitado; o descarte no ERP vem no resultado).</summary>
    private static async Task RecusarAsync(AmbienteUi pdv, string? resultado = null)
    {
        await using var db = Banco(pdv);
        var evento = await db.EventosSaida.SingleAsync(e => e.Tipo == "orcamento.criado_no_caixa", Ct);
        evento.Status = StatusEventoSaida.Rejeitado;
        evento.UltimoErro = "VENDEDOR_INVALIDO: vendedor inativo";
        evento.Resultado = resultado;
        await db.SaveChangesAsync(Ct);
    }

    private static async Task<DialogoOrcamentoViewModel> AbrirListaAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        pdv.Tecla(Key.F9);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel, $"F9 abre a lista ({venda.Mensagem})");
        return (DialogoOrcamentoViewModel)venda.Dialogo!;
    }

    private static async Task<(AmbienteUi Pdv, VendaViewModel Venda, SincronizacaoDoOrcamento Sync)> IniciarAsync(string? raiz = null)
    {
        SincronizacaoDoOrcamento? sync = null;
        var pdv = await AmbienteUi.IniciarAsync(raiz, apagar: raiz is null, ajustar: s => s.AddSingleton<IServicoSincronizacao>(sp =>
            sync = new SincronizacaoDoOrcamento(sp.GetRequiredService<ServicoSincronizacaoHttp>())));
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await ConfigurarAsync(pdv, ChavesConfiguracao.OrcamentoPdv, "true");
        await HabilitarF9Async(pdv);
        await venda.RecarregarAtalhosAsync();
        Servico(pdv).EsperaNumeroOrcamento = TimeSpan.FromSeconds(2);
        return (pdv, venda, sync!);
    }

    /// <summary>Os eventos do outbox fora os da sessão de caixa (o <c>caixa.aberto</c> do login).</summary>
    private static Task<List<EventoSaida>> DaVendaAsync(PdvDbContext db) =>
        db.EventosSaida.AsNoTracking().Where(e => e.AgregadoTipo != "sessao_caixa").ToListAsync(Ct);

    private static async Task DoisGelosAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => Servico(pdv).Atual?.ItensAtivos.Sum(i => i.Quantidade) == 2m, "dois gelos na venda");
    }

    private static async Task<DialogoSalvarOrcamentoViewModel> AbrirSalvarAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        pdv.Tecla(Key.F9);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel, $"F9 abre os orçamentos ({venda.Mensagem})");
        Assert.True(((DialogoOrcamentoViewModel)venda.Dialogo!).PodeSalvar);
        pdv.Tecla(Key.S, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoSalvarOrcamentoViewModel, $"Ctrl+S abre o salvar ({(venda.Dialogo as DialogoViewModel)?.Erro})");
        await pdv.EsperarFocoAsync("CampoNomeOrcamento");
        return (DialogoSalvarOrcamentoViewModel)venda.Dialogo!;
    }

    [AvaloniaFact]
    public async Task Ctrl_S_salva_encerra_a_venda_sem_venda_e_com_o_numero_no_prazo_imprime()
    {
        var (pdv, venda, sync) = await IniciarAsync();
        using var _ = pdv;
        sync.AoAcordar = () => ConfirmarAsync(pdv, 555);
        await DoisGelosAsync(pdv, venda);
        var vendaId = Servico(pdv).Atual!.Id;
        var total = Servico(pdv).Atual!.Total;
        var acordadas = sync.Acordadas;

        var dialogo = await AbrirSalvarAsync(pdv, venda);
        Assert.Equal(string.Empty, dialogo.Nome);
        Assert.Equal(ServicoVenda.DiasValidadeOrcamentoPadrao.ToString(System.Globalization.CultureInfo.InvariantCulture), dialogo.Validade);
        // Sem o nome, recusa e o diálogo fica.
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => dialogo.Erro == ServicoVenda.MensagemNomeOrcamento, "nome obrigatório");
        pdv.Digitar("CLIENTE DE TESTE");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.CaixaLivre, $"venda encerrada ({dialogo.Erro})");

        Assert.Null(Servico(pdv).Atual);
        Assert.StartsWith("Orçamento ORC00555 salvo", venda.Mensagem, StringComparison.Ordinal);
        Assert.True(sync.Acordadas > acordadas, "a fila sobe na hora");
        await using var db = Banco(pdv);
        // Além do caixa.aberto, só o evento do orçamento: nem venda.finalizada nem venda.cancelada.
        var evento = Assert.Single(await DaVendaAsync(db));
        Assert.Equal(("orcamento.criado_no_caixa", 1), (evento.Tipo, evento.VersaoSchema));
        var payload = JsonNode.Parse(evento.Payload)!["orcamentos"]!;
        Assert.Equal(("CLIENTE DE TESTE", total, 15), (payload["nome"]!.GetValue<string>(), decimal.Parse(payload["total"]!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture), payload["dias_validade"]!.GetValue<int>()));
        var orcamento = await db.Set<OrcamentoRegistro>().AsNoTracking().SingleAsync(o => o.Id == evento.AgregadoId, Ct);
        Assert.Equal((555, "aberto", "pdv"), (orcamento.Codigo, orcamento.Status, orcamento.Origem));
        var linha = await db.Vendas.AsNoTracking().SingleAsync(v => v.Id == vendaId, Ct);
        Assert.NotNull(linha.ExcluidoEm);
        Assert.Equal(1, await db.LogAuditoriaLocal.AsNoTracking().CountAsync(l => l.Acao == "criar" && l.Entidade == "orcamentos", Ct));
        // O orçamento impresso pelo layout da térmica, com o número.
        var impresso = RenderizadorEscPos.RenderizarTexto(await db.FilaImpressao.AsNoTracking()
            .Where(f => f.TipoDocumento == LayoutOrcamento.TipoDocumento && f.ReferenciaId == orcamento.Id).Select(f => f.Conteudo).SingleAsync(Ct));
        Assert.Contains("ORC00555", impresso, StringComparison.Ordinal);
        Assert.Contains("CLIENTE DE TESTE", impresso, StringComparison.Ordinal);

        // A venda encerrada não segura o fechamento do caixa.
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>().SessaoCaixaId!.Value;
        Assert.False(await pdv.Servicos.GetRequiredService<RepositorioCaixa>().VendaPendenteAsync(sessao, Ct));
    }

    [AvaloniaFact]
    public async Task Sem_o_numero_no_prazo_fica_pendente_e_o_Ctrl_P_imprime_quando_chega_sem_outro_orcamento()
    {
        var (pdv, venda, _) = await IniciarAsync();
        using var __ = pdv;
        Servico(pdv).EsperaNumeroOrcamento = TimeSpan.Zero;
        await DoisGelosAsync(pdv, venda);

        var salvo = await Servico(pdv).SalvarComoOrcamentoAsync(new DadosNovoOrcamento("CLIENTE DE TESTE", "(11) 90000-0000", null, 7, null), Ct);
        Assert.Null(salvo.Codigo);
        Assert.StartsWith(ServicoVenda.MensagemOrcamentoSemNumero, salvo.Mensagem, StringComparison.Ordinal);
        await using (var db = Banco(pdv))
        {
            Assert.Equal(0, await db.FilaImpressao.CountAsync(f => f.TipoDocumento == LayoutOrcamento.TipoDocumento, Ct));
        }

        // Na lista do F9: o pendente primeiro; o Enter e o Ctrl+P recusam com a mensagem.
        pdv.Tecla(Key.F9);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel, "F9 abre a lista");
        var lista = (DialogoOrcamentoViewModel)venda.Dialogo!;
        var pendente = lista.Abertos[0];
        Assert.Equal((salvo.Id, OrcamentoAberto.ExibicaoPendente), (pendente.Id, pendente.CodigoExibicao));
        Assert.False(lista.PodeSalvar);
        pdv.Tecla(Key.Down);
        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => lista.Erro == ServicoVenda.MensagemNumeroAindaPendente, "Ctrl+P recusa o pendente");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => lista.Erro == ServicoVenda.MensagemNumeroAindaPendente && Servico(pdv).Atual is null, "Enter não importa o pendente");

        // O número chega (a fila subiu depois) com a lista ainda aberta: o Ctrl+P imprime o mesmo orçamento, e a mensagem diz
        // o número impresso (não o "Nº pendente" da lista aberta antes).
        await ConfirmarAsync(pdv, 777);
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var maria = sessao.Operador!;
        sessao.Operador = maria with
        {
            Permissoes = new HashSet<string>(maria.Permissoes!.Where(p => p is not PermissoesPdv.OrcamentoCriar and not PermissoesPdv.OrcamentoImportar), StringComparer.Ordinal),
        };
        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => lista.Erro == ServicoVenda.MensagemImprimirOrcamentoSemPermissao, "Ctrl+P sem as permissões de orçamento");
        sessao.Operador = maria;
        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is null, $"Ctrl+P imprime ({lista.Erro})");
        Assert.Equal("Orçamento ORC00777 enviado para a impressora.", venda.Mensagem);
        await using var leitura = Banco(pdv);
        Assert.Equal(1, await leitura.Set<OrcamentoRegistro>().CountAsync(Ct));
        Assert.Equal(777, (await leitura.Set<OrcamentoRegistro>().AsNoTracking().SingleAsync(Ct)).Codigo);
        Assert.Single(await DaVendaAsync(leitura));
        Assert.Equal("ORC00777", await leitura.VendasOrcamento.AsNoTracking().Select(v => v.Codigo).SingleAsync(Ct));
        var impresso = RenderizadorEscPos.RenderizarTexto(await leitura.FilaImpressao.AsNoTracking()
            .Where(f => f.TipoDocumento == LayoutOrcamento.TipoDocumento).Select(f => f.Conteudo).SingleAsync(Ct));
        Assert.Contains("ORC00777", impresso, StringComparison.Ordinal);
        Assert.Contains("(11) 90000-0000", impresso, StringComparison.Ordinal);
        // Reaberto, o F9 mostra o número.
        var reaberta = await AbrirListaAsync(pdv, venda);
        Assert.Equal((salvo.Id, "ORC00777"), (reaberta.Abertos[0].Id, reaberta.Abertos[0].CodigoExibicao));
    }

    [AvaloniaFact]
    public async Task Com_eventos_na_frente_o_numero_fica_pendente_e_a_lista_o_mostra_quando_chega()
    {
        var (pdv, venda, sync) = await IniciarAsync();
        using var _ = pdv;
        // O caixa.aberto do login está na frente da fila, e o push dublê sobe um evento por vez: o salvar acorda a fila uma
        // vez, sobe só o da frente e o número do orçamento não chega no prazo.
        sync.AoAcordar = () => SubirUmAsync(pdv, 778);
        await DoisGelosAsync(pdv, venda);
        await using (var db = Banco(pdv))
        {
            Assert.True(await db.EventosSaida.AnyAsync(e => e.AgregadoTipo == "sessao_caixa" && e.Status == StatusEventoSaida.Pendente, Ct));
        }

        var salvo = await Servico(pdv).SalvarComoOrcamentoAsync(new DadosNovoOrcamento("CLIENTE DE TESTE", null, null, 15, null), Ct);
        Assert.Null(salvo.Codigo);
        Assert.StartsWith(ServicoVenda.MensagemOrcamentoSemNumero, salvo.Mensagem, StringComparison.Ordinal);
        await using (var db = Banco(pdv))
        {
            Assert.Equal(StatusEventoSaida.Pendente, (await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "orcamento.criado_no_caixa", Ct)).Status);
        }

        // O ciclo seguinte sobe o do orçamento. O F9 já mostra o número (a lista resolve o pendente, sem esperar o pull) e o
        // grava na linha local; um orçamento só.
        await sync.AcordarAsync(Ct);
        var lista = await AbrirListaAsync(pdv, venda);
        var linha = Assert.Single(lista.Abertos);
        Assert.Equal((salvo.Id, false, "ORC00778"), (linha.Id, linha.Pendente, linha.CodigoExibicao));
        await using var leitura = Banco(pdv);
        Assert.Equal(778, (await leitura.Set<OrcamentoRegistro>().AsNoTracking().SingleAsync(Ct)).Codigo);
    }

    [AvaloniaFact]
    public async Task O_orcamento_recusado_pela_nuvem_fica_recusado_na_lista_e_o_descartado_sai_dela()
    {
        var (pdv, venda, _) = await IniciarAsync();
        using var __ = pdv;
        Servico(pdv).EsperaNumeroOrcamento = TimeSpan.Zero;
        await DoisGelosAsync(pdv, venda);
        var salvo = await Servico(pdv).SalvarComoOrcamentoAsync(new DadosNovoOrcamento("CLIENTE DE TESTE", null, null, 15, null), Ct);
        Assert.Null(salvo.Codigo);

        // Recusado (o erro ou o retido da nuvem; a Central mostra o motivo): "Nº recusado", e o Enter e o Ctrl+P dizem isso.
        await RecusarAsync(pdv);
        var lista = await AbrirListaAsync(pdv, venda);
        var recusado = Assert.Single(lista.Abertos);
        Assert.Equal((salvo.Id, true, OrcamentoAberto.ExibicaoRecusado), (recusado.Id, recusado.Recusado, recusado.CodigoExibicao));
        pdv.Tecla(Key.Down);
        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => lista.Erro == ServicoVenda.MensagemOrcamentoRecusado, "Ctrl+P recusa o recusado");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => lista.Erro == ServicoVenda.MensagemOrcamentoRecusado && Servico(pdv).Atual is null, "Enter não importa o recusado");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "lista fechada");

        // Descartado na fila de decisão do ERP: a nuvem nunca terá o orçamento, e ele sai da lista. Nenhum outro nasceu.
        await RecusarAsync(pdv, """{"descartado":true}""");
        lista = await AbrirListaAsync(pdv, venda);
        Assert.DoesNotContain(lista.Abertos, o => o.Id == salvo.Id);
        await using var db = Banco(pdv);
        Assert.Equal(1, await db.Set<OrcamentoRegistro>().CountAsync(Ct));
        Assert.Equal(0, await db.FilaImpressao.CountAsync(f => f.TipoDocumento == LayoutOrcamento.TipoDocumento, Ct));
    }

    [AvaloniaFact]
    public async Task Durante_a_espera_do_numero_o_Esc_nao_fecha_e_o_fim_nao_mexe_na_venda_seguinte()
    {
        var (pdv, venda, sync) = await IniciarAsync();
        using var _ = pdv;
        var liberar = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        sync.AoAcordar = async () =>
        {
            await liberar.Task;
            await ConfirmarAsync(pdv, 556);
        };
        await DoisGelosAsync(pdv, venda);
        var dialogo = await AbrirSalvarAsync(pdv, venda);
        pdv.Digitar("CLIENTE DE TESTE");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => dialogo.Salvando && Servico(pdv).Atual is null, $"o salvar espera o número ({dialogo.Erro})");
        Assert.Equal(DialogoSalvarOrcamentoViewModel.DicaSalvando, dialogo.Dica);

        // O Esc na espera não fecha o diálogo (a venda já foi encerrada; a tela volta com a mensagem).
        pdv.Tecla(Key.Escape);
        Assert.Same(dialogo, venda.Dialogo);
        liberar.SetResult();
        await pdv.EsperarAsync(() => venda.Dialogo is null, "o salvar terminou");
        Assert.False(dialogo.Salvando);
        Assert.StartsWith("Orçamento ORC00556 salvo", venda.Mensagem, StringComparison.Ordinal);

        // O fim de um salvar cujo diálogo já não é o aberto só mostra a mensagem: o multiplicador da venda seguinte fica.
        sync.AoAcordar = null;
        Servico(pdv).EsperaNumeroOrcamento = TimeSpan.Zero;
        await DoisGelosAsync(pdv, venda);
        venda.DefinirMultiplicador(6m);
        var outro = new DialogoSalvarOrcamentoViewModel(venda, new PreparoOrcamento("CLIENTE DE TESTE", 15, null, 0m, 0, []));
        await venda.SalvarComoOrcamentoAsync(new DadosNovoOrcamento("CLIENTE DE TESTE", null, null, 15, null), outro);
        Assert.Equal(6m, venda.MultiplicadorPendente);
        Assert.StartsWith(ServicoVenda.MensagemOrcamentoSemNumero, venda.Mensagem, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Sem_internet_sem_a_permissao_ou_com_pagamento_recusa_e_a_venda_fica()
    {
        var (pdv, venda, sync) = await IniciarAsync();
        using var _ = pdv;
        var servico = Servico(pdv);
        await DoisGelosAsync(pdv, venda);
        var dados = new DadosNovoOrcamento("CLIENTE DE TESTE", null, null, 15, null);

        sync.Online = false;
        var offline = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararOrcamentoAsync(Ct));
        Assert.Equal(ServicoVenda.MensagemOrcamentoRequerConexao, offline.Message);
        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.SalvarComoOrcamentoAsync(dados, Ct));
        // Pelo F9: o Ctrl+S mostra a recusa no próprio diálogo.
        pdv.Tecla(Key.F9);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel, "F9 abre a lista");
        pdv.Tecla(Key.S, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => (venda.Dialogo as DialogoViewModel)?.Erro == ServicoVenda.MensagemOrcamentoRequerConexao, "Ctrl+S sem internet");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "lista fechada");
        sync.Online = true;

        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var maria = sessao.Operador!;
        sessao.Operador = maria with { Permissoes = new HashSet<string>(maria.Permissoes!.Where(p => p != PermissoesPdv.OrcamentoCriar), StringComparer.Ordinal) };
        var semPermissao = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.SalvarComoOrcamentoAsync(dados, Ct));
        Assert.Equal(ServicoVenda.MensagemCriarOrcamentoSemPermissao, semPermissao.Message);
        sessao.Operador = maria;

        servico.Atual!.IniciarPagamento();
        var emPagamento = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.SalvarComoOrcamentoAsync(dados, Ct));
        Assert.Equal(Core.Vendas.OrcamentoDaVenda.MensagemForaDoAndamento, emPagamento.Message);

        // De volta aos itens (o Esc do F10) com o pagamento lançado: a recusa é a do pagamento.
        servico.Atual!.LancarPagamento(ServicoVenda.Dinheiro, 1m, DateTimeOffset.UtcNow);
        servico.Atual!.VoltarParaItens();
        var comPagamento = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.SalvarComoOrcamentoAsync(dados, Ct));
        Assert.Equal(Core.Vendas.OrcamentoDaVenda.MensagemComPagamento, comPagamento.Message);

        Assert.NotNull(servico.Atual);
        await using var db = Banco(pdv);
        Assert.Empty(await DaVendaAsync(db));
        Assert.Equal(0, await db.Set<OrcamentoRegistro>().CountAsync(Ct));
        Assert.Null((await db.Vendas.AsNoTracking().SingleAsync(Ct)).ExcluidoEm);
    }

    /// <summary>Um <c>orcamento_logado</c> no espelho (o pull do <c>templates_documentos</c>; F3-B76).</summary>
    private static Task TemplateAsync(AmbienteUi pdv, string conteudo, Guid? lojaId, bool padrao = true, bool excluido = false)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new TemplateDocumentoRegistro
                {
                    Id = Guid.CreateVersion7(), Tipo = "orcamento_logado", Nome = "Orçamento de teste", Formato = "html", Conteudo = conteudo,
                    LojaId = lojaId, Padrao = padrao, Ativo = true, CriadoEm = agora, AtualizadoEm = agora, ExcluidoEm = excluido ? agora : null,
                    Versao = 1,
                },
            ],
            Ct);
    }

    private static async Task<string> ImpressoAsync(AmbienteUi pdv, Guid orcamentoId)
    {
        await using var db = Banco(pdv);
        return RenderizadorEscPos.RenderizarTexto(await db.FilaImpressao.AsNoTracking()
            .Where(f => f.TipoDocumento == LayoutOrcamento.TipoDocumento && f.ReferenciaId == orcamentoId).OrderBy(f => f.CriadoEm)
            .Select(f => f.Conteudo).FirstAsync(Ct));
    }

    /// <summary>O template da loja editado: o salvar e o Ctrl+P imprimem o texto dele, com o fim fixo do caixa (F3-B76).</summary>
    [AvaloniaFact]
    public async Task Com_o_template_da_loja_no_espelho_o_salvar_e_o_Ctrl_P_imprimem_o_texto_dele()
    {
        var (pdv, venda, sync) = await IniciarAsync();
        using var _ = pdv;
        // O da loja vale mais que o de todas as lojas; o excluído e o que não é padrão não contam.
        await TemplateAsync(pdv, "<p>DE TODAS AS LOJAS</p>", null);
        await TemplateAsync(pdv, "<p>EXCLUIDO</p>", CatalogoDemonstracao.LojaDemonstracao, excluido: true);
        await TemplateAsync(pdv, "<p>NAO PADRAO</p>", CatalogoDemonstracao.LojaDemonstracao, padrao: false);
        await TemplateAsync(
            pdv,
            "<h2>PEDIDO {{orcamento.numero}}</h2><p>Cliente: {{cliente.nome}}</p><p>Tel.: {{cliente.telefone}}</p><p>{{cliente.email}}</p>"
            + "<p>Validade: <strong>{{orcamento.validade}}</strong></p><hr>{{orcamento.itens}}<table><tr><td>Total</td><td>{{totais.total}}</td></tr></table>"
            + "<p>Volte sempre &amp; obrigado!</p><script>alert(1)</script>",
            CatalogoDemonstracao.LojaDemonstracao);
        sync.AoAcordar = () => ConfirmarAsync(pdv, 432);
        await DoisGelosAsync(pdv, venda);
        var total = Servico(pdv).Atual!.Total;

        var salvo = await Servico(pdv).SalvarComoOrcamentoAsync(new DadosNovoOrcamento("CLIENTE DE TESTE", "(11) 90000-0000", null, 7, null), Ct);
        Assert.Equal(432, salvo.Codigo);
        await using var db = Banco(pdv);
        var orcamento = await db.Set<OrcamentoRegistro>().AsNoTracking().SingleAsync(o => o.Id == salvo.Id, Ct);
        var impresso = await ImpressoAsync(pdv, salvo.Id);
        var linhas = impresso.Split('\n');
        Assert.Contains("PEDIDO 432", impresso, StringComparison.Ordinal);
        Assert.Contains("Cliente: CLIENTE DE TESTE", impresso, StringComparison.Ordinal);
        Assert.Contains("Tel.: (11) 90000-0000", impresso, StringComparison.Ordinal);
        Assert.Contains($"Validade: {orcamento.ValidoAte:dd/MM/yyyy}", impresso, StringComparison.Ordinal);
        Assert.Contains("Volte sempre & obrigado!", impresso, StringComparison.Ordinal);
        Assert.Contains("44 GELO ESCAMA 5KG", impresso, StringComparison.Ordinal);
        Assert.Contains(linhas, l => l.StartsWith("  1 UN x R$ 12,90", StringComparison.Ordinal) && l.EndsWith("R$ 12,90", StringComparison.Ordinal));
        Assert.Contains(linhas, l => l.StartsWith("Total", StringComparison.Ordinal) && l.EndsWith(ValoresTemplateOrcamento.Reais(total), StringComparison.Ordinal));
        // O fim fixo do caixa: o código de barras do número e o "não fiscal".
        Assert.Contains(string.Format(System.Globalization.CultureInfo.InvariantCulture, RenderizadorEscPos.MarcaCodigoBarras, "ORC00432"), impresso, StringComparison.Ordinal);
        Assert.Contains("Documento não fiscal", impresso, StringComparison.Ordinal);
        // Nem o layout simples, nem os outros templates, nem o script.
        Assert.DoesNotContain(LayoutOrcamento.Aviso, impresso, StringComparison.Ordinal);
        Assert.DoesNotContain("DE TODAS AS LOJAS", impresso, StringComparison.Ordinal);
        Assert.DoesNotContain("EXCLUIDO", impresso, StringComparison.Ordinal);
        Assert.DoesNotContain("NAO PADRAO", impresso, StringComparison.Ordinal);
        Assert.DoesNotContain("alert", impresso, StringComparison.Ordinal);
        Assert.All(linhas.Where(l => !l.StartsWith('✂')), l => Assert.True(l.Length <= 48, $"linha de {l.Length} > 48: {l}"));

        // O Ctrl+P na lista do F9 reimprime pelo mesmo template.
        var lista = await AbrirListaAsync(pdv, venda);
        Assert.Equal("ORC00432", lista.Abertos[0].CodigoExibicao);
        pdv.Tecla(Key.Down);
        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is null, $"Ctrl+P imprime ({lista.Erro})");
        var reimpressos = await db.FilaImpressao.AsNoTracking()
            .Where(f => f.TipoDocumento == LayoutOrcamento.TipoDocumento && f.ReferenciaId == salvo.Id).Select(f => f.Conteudo).ToListAsync(Ct);
        Assert.Equal(2, reimpressos.Count);
        Assert.All(reimpressos, c => Assert.Contains("PEDIDO 432", RenderizadorEscPos.RenderizarTexto(c), StringComparison.Ordinal));
    }

    /// <summary>Sem template, com o padrão de fábrica ou com o que não dá nenhuma linha: o layout simples (F3-B76).</summary>
    [AvaloniaTheory]
    [InlineData(null)]
    [InlineData(TemplateTermico.ConteudoPadraoFabrica)]
    [InlineData("<p>{{cliente.email}}</p><script>x</script>")]
    public async Task Sem_o_template_editado_o_orcamento_sai_no_layout_simples(string? conteudo)
    {
        var (pdv, venda, sync) = await IniciarAsync();
        using var _ = pdv;
        if (conteudo is not null)
        {
            await TemplateAsync(pdv, conteudo, null);
        }

        sync.AoAcordar = () => ConfirmarAsync(pdv, 433);
        await DoisGelosAsync(pdv, venda);
        var salvo = await Servico(pdv).SalvarComoOrcamentoAsync(new DadosNovoOrcamento("CLIENTE DE TESTE", null, null, 7, null), Ct);
        Assert.Equal(433, salvo.Codigo);
        var impresso = await ImpressoAsync(pdv, salvo.Id);
        Assert.Contains(LayoutOrcamento.Titulo, impresso, StringComparison.Ordinal);
        Assert.Contains("Apresente este número", impresso, StringComparison.Ordinal);
        Assert.Contains("ORC00433", impresso, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task A_venda_salva_como_orcamento_nao_volta_depois_do_reinicio()
    {
        var raiz = AmbienteUi.NovaRaiz();
        try
        {
            var (pdv, venda, sync) = await IniciarAsync(raiz);
            using (pdv)
            {
                sync.AoAcordar = () => ConfirmarAsync(pdv, 901);
                await DoisGelosAsync(pdv, venda);
                var salvo = await Servico(pdv).SalvarComoOrcamentoAsync(new DadosNovoOrcamento("CLIENTE DE TESTE", null, null, 15, null), Ct);
                Assert.Equal(901, salvo.Codigo);
            }

            using var segundo = await AmbienteUi.IniciarAsync(raiz, apagar: false);
            var depois = await segundo.LogarAsync();
            Assert.Null(Servico(segundo).Atual);
            Assert.True(depois.CaixaLivre);
            Assert.Empty(depois.Itens);
        }
        finally
        {
            Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
            try
            {
                Directory.Delete(raiz, recursive: true);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                // A pasta fica no %TEMP% se o SQLite ainda a segurar.
            }
        }
    }
}
