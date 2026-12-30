using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Atalhos;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Protocolo;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// A nuvem dublê das rotas do orçamento (F3-B60) para o caixa (F3-B63): a consulta, a reserva e a liberação respondem pelo
/// que o teste programa, cada chamada fica registrada e, fora do ar (ou sem resposta programada), falha como a rede.
/// </summary>
internal sealed class ClienteSyncOrcamentos : IClienteSync
{
    public bool ForaDoAr { get; set; }

    /// <summary>A resposta das rotas que gravam (método, rota): o objeto devolvido ou a recusa lançada.</summary>
    public Func<HttpMethod, string, object>? Alterar { get; set; }

    public List<(HttpMethod Metodo, string Rota)> Alteracoes { get; } = [];

    /// <summary>A resposta do <c>GET</c> (rota): o objeto devolvido ou a recusa lançada; sem ela, a consulta falha como a rede.</summary>
    public Func<string, object>? Consultar { get; set; }

    public List<string> Consultas { get; } = [];

    public static Action<IServiceCollection> Registrar(ClienteSyncOrcamentos cliente) => servicos =>
        servicos.AddSingleton(_ => new ConsultasOnline(cliente, null, RepeticaoOnline.Balcao with { Espera = TimeSpan.Zero }));

    public Task<T> ConsultarAsync<T>(string rota, CancellationToken ct = default)
    {
        lock (Consultas)
        {
            Consultas.Add(rota);
        }

        return ForaDoAr || Consultar is null
            ? throw new HttpRequestException("Nuvem dublê fora do ar.")
            : Task.FromResult((T)Consultar(rota));
    }

    public Task<T> AlterarAsync<T>(HttpMethod metodo, string rota, object? corpo, Guid requisicaoId, CancellationToken ct = default, bool noBalcao = false)
    {
        lock (Alteracoes)
        {
            Alteracoes.Add((metodo, rota));
        }

        return ForaDoAr || Alterar is null
            ? throw new HttpRequestException("Nuvem dublê fora do ar.")
            : Task.FromResult((T)Alterar(metodo, rota));
    }

    public Task<RespostaAtivacao> AtivarAsync(Uri urlApi, RequisicaoAtivacao requisicao, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaEstado> EstadoAsync(CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaPull> PullAsync(string fluxo, long desde, int limite, long? teto = null, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaPush> PushAsync(RequisicaoPush lote, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaHeartbeat> HeartbeatAsync(RequisicaoHeartbeat heartbeat, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaEventosStatus> EventosStatusAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaRecuperar> RecuperarAsync(long desdeSequencia, int limite, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaSaldosOutrasLojas> SaldosOutrasLojasAsync(Guid produtoId, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<ArquivoBaixado> BaixarArquivoAsync(Guid arquivoId, VarianteImagem variante, string? etag, int limiteBytes, CancellationToken ct = default) =>
        throw new NotSupportedException();

    public Task<bool> SaudeAsync(Uri urlApi, CancellationToken ct = default) => throw new NotSupportedException();
}

/// <summary>
/// O orçamento no caixa (PDV 24.1; F3-B63; README do PDV › decisão 140), no terminal de demonstração com a nuvem dublê das
/// reservas: o <c>ORC</c> + código importa com a reserva, o preço e o desconto do orçamento, e a finalização grava o
/// <c>orcamento.convertido</c> logo depois do <c>venda.finalizada</c> (com o <c>item_orcamento_id</c> das linhas); o vencido
/// entra pelo cadastro, sem o desconto; o canal único (a consulta antes da reserva: a versão nova no ERP, a reserva de outro
/// caixa e o <c>POST</c> sem resposta que a consulta confirma); o 409 de outro caixa recusa; sem resposta, importa com o aviso;
/// o mesmo orçamento não entra em duas vendas do caixa; o cliente e as observações vêm junto; os "Cascos trazidos" de cada
/// retornável antes do código guardado pela pergunta; o Ctrl+Del tira (o <c>DELETE</c> da reserva, a regra do F4 e a
/// auditoria); cancelar a venda solta a reserva; sem a chave da loja, ou sem a onda R5 anunciada num terminal real, o F9 bipa
/// e o <c>ORC</c> vai para a pesquisa; a pergunta do início só com as duas chaves. Orçamento e valores inventados.
/// </summary>
public class OrcamentoCaixaTelasTests
{
    internal static readonly Guid Orcamento = Guid.Parse("01a18760-5a6b-7c8d-9e0f-1a2b3c4d5f31");
    private static readonly Guid ItemGelo = Guid.Parse("01a18760-5a6b-7c8d-9e0f-1a2b3c4d5f32");
    private static readonly Guid Gelo = CatalogoDemonstracao.Produto(44);
    private static readonly Guid Cerveja600 = CatalogoDemonstracao.Produto(600);
    private static readonly Guid Pessoa = Guid.Parse("01a18760-5a6b-7c8d-9e0f-1a2b3c4d5f33");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    /// <summary>O orçamento na nuvem: a reserva (deste caixa, por padrão, ou de outro; nula sem reserva) e a versão.</summary>
    internal static RespostaOrcamentoOnline Resposta(
        bool vencido = false, long versao = 1904417, int? caixaDaReserva = 1, bool propria = true, string status = "aberto") => new(
        "2026-12-28T12:00:00.000Z", Orcamento, 321, status, true, false, "2026-12-28", 7, "2027-01-04", vencido, null, null,
        caixaDaReserva is { } caixa ? new ReservaOrcamentoOnline(propria, caixa, "2026-12-28T14:00:00.000Z") : null, versao);

    /// <summary>O <c>GET</c> antes da reserva: aberto, sem reserva, na mesma versão do espelho (1).</summary>
    internal static RespostaOrcamentoOnline NaNuvem(long versao = 1) => Resposta(versao: versao, caixaDaReserva: null);

    internal static Task ConfigurarAsync(AmbienteUi pdv, string chave, string valorJson)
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

    /// <summary>
    /// O orçamento 321: 2 GELO a R$ 10,00 com R$ 1,00 de desconto no item (R$ 19,00) e R$ 2,00 no total; com
    /// <paramref name="comCerveja"/>, mais 2 CERV ORIGINAL 600ML RET (retornável) a R$ 9,90.
    /// </summary>
    private static async Task GravarOrcamentoAsync(AmbienteUi pdv, int diasValidade = 7, bool comCerveja = false, Action<OrcamentoRegistro>? ajustar = null)
    {
        var agora = DateTimeOffset.UtcNow;
        var hoje = DateOnly.FromDateTime(agora.UtcDateTime);
        await using var db = Banco(pdv);
        var orcamento = new OrcamentoRegistro
        {
            Id = Orcamento,
            Codigo = 321,
            LojaId = CatalogoDemonstracao.LojaDemonstracao,
            Nome = "CLIENTE DE TESTE",
            Data = hoje.AddDays(-10),
            DiasValidade = (short)diasValidade,
            ValidoAte = hoje.AddDays(diasValidade - 10),
            DescontoTipo = "valor",
            DescontoValor = 2m,
            SubtotalBruto = comCerveja ? 39.80m : 20m,
            Total = comCerveja ? 36.80m : 17m,
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 1,
        };
        ajustar?.Invoke(orcamento);
        db.Add(orcamento);
        db.Add(new ItemOrcamentoRegistro
        {
            Id = ItemGelo,
            OrcamentoId = Orcamento,
            Sequencia = 1,
            ProdutoId = Gelo,
            Descricao = "GELO ESCAMA 5KG",
            Unidade = "UN",
            Quantidade = 2m,
            PrecoUnitario = 10m,
            DescontoItem = 1m,
            ValorTotal = 19m,
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 1,
        });
        if (comCerveja)
        {
            db.Add(new ItemOrcamentoRegistro
            {
                Id = Guid.CreateVersion7(),
                OrcamentoId = Orcamento,
                Sequencia = 2,
                ProdutoId = Cerveja600,
                Descricao = "CERV ORIGINAL 600ML RET",
                Unidade = "UN",
                Quantidade = 2m,
                PrecoUnitario = 9.90m,
                ValorTotal = 19.80m,
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
        }

        await db.SaveChangesAsync(Ct);
    }

    /// <summary>O terminal deixa de ser o de demonstração e passa a ler os recursos da nuvem pelo <c>estado_conexao</c>.</summary>
    private static async Task AnunciarAsync(AmbienteUi pdv, string versoes)
    {
        await using var db = Banco(pdv);
        var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
        identidade.UrlApi = "https://api.exemplo/";
        var estado = await db.EstadoConexao.FirstOrDefaultAsync(Ct);
        if (estado is null)
        {
            estado = new EstadoConexao();
            db.EstadoConexao.Add(estado);
        }

        estado.VersoesSchemaNuvem = versoes;
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>O F9 habilitado no mapa da empresa (o ERP o liga ao gravar <c>pdv.orcamento_pdv</c>), como o pull.</summary>
    private static Task HabilitarF9Async(AmbienteUi pdv)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new AtalhoPdvRegistro
                {
                    Id = Guid.CreateVersion7(), LojaId = null, Acao = AcoesAtalho.PedidosOrcamentos, Tecla = "F9", Habilitado = true, Ordem = 4,
                    CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
            ],
            Ct);
    }

    internal static async Task FinalizarEmDinheiroAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");
    }

    internal static async Task<List<EventoSaida>> EventosAsync(AmbienteUi pdv)
    {
        await using var banco = Banco(pdv);
        return await banco.EventosSaida.AsNoTracking().OrderBy(e => e.SequenciaTerminal).ToListAsync(Ct);
    }

    private static async Task<(AmbienteUi Pdv, VendaViewModel Venda, ClienteSyncOrcamentos Nuvem)> IniciarAsync(
        int diasValidade = 17, bool vencido = false, bool comCerveja = false, Action<OrcamentoRegistro>? ajustar = null)
    {
        var nuvem = new ClienteSyncOrcamentos();
        var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncOrcamentos.Registrar(nuvem));
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await ConfigurarAsync(pdv, ChavesConfiguracao.OrcamentoPdv, "true");
        await GravarOrcamentoAsync(pdv, diasValidade, comCerveja, ajustar);
        nuvem.Alterar = (_, _) => Resposta(vencido);
        await venda.RecarregarAtalhosAsync();
        return (pdv, venda, nuvem);
    }

    [AvaloniaFact]
    public async Task Orc_no_campo_importa_com_a_reserva_o_preco_e_o_desconto_e_a_finalizacao_grava_o_convertido_depois_da_venda()
    {
        var (pdv, venda, nuvem) = await IniciarAsync();
        using var _ = pdv;
        var servico = Servico(pdv);

        await pdv.EntrarCodigoAsync("orc00321");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "item do orçamento");
        var atual = servico.Atual!;
        Assert.Equal(Orcamento, atual.OrcamentoId);
        var item = Assert.Single(atual.ItensAtivos);
        Assert.Equal(10m, item.PrecoUnitario);
        Assert.Equal(17m, atual.Total);
        Assert.StartsWith("Orçamento ORC00321 importado", venda.Mensagem, StringComparison.Ordinal);
        Assert.Contains(nuvem.Alteracoes, a => a.Metodo == HttpMethod.Post && a.Rota == $"sync/consultas/orcamentos/{Orcamento:D}/reservar");

        // Um orçamento por venda.
        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ImportarOrcamentoAsync("321", Ct));

        await FinalizarEmDinheiroAsync(pdv, venda);

        await using var banco = Banco(pdv);
        var eventos = await banco.EventosSaida.AsNoTracking().OrderBy(e => e.SequenciaTerminal).ToListAsync(Ct);
        var finalizada = Assert.Single(eventos, e => e.Tipo == "venda.finalizada");
        var convertido = Assert.Single(eventos, e => e.Tipo == "orcamento.convertido");
        Assert.Equal(finalizada.SequenciaTerminal + 1, convertido.SequenciaTerminal);
        var payload = JsonNode.Parse(finalizada.Payload)!;
        Assert.Equal(Orcamento.ToString("D"), payload["vendas"]!["orcamento_id"]!.GetValue<string>());
        // A linha do orçamento leva o item de origem (o ERP marca o item convertido por ele).
        var linha = Assert.Single(payload["itens_venda"]!.AsArray());
        Assert.Equal(ItemGelo.ToString("D"), linha!["item_orcamento_id"]!.GetValue<string>());
        Assert.Equal(Orcamento.ToString("D"), JsonNode.Parse(convertido.Payload)!["orcamento_id"]!.GetValue<string>());
        var espelho = await banco.Set<OrcamentoRegistro>().AsNoTracking().SingleAsync(o => o.Id == Orcamento, Ct);
        Assert.Equal("convertido", espelho.Status);

        // O convertido não importa de novo (o espelho já diz).
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ImportarOrcamentoAsync("ORC00321", Ct));
        Assert.Contains("convertido", recusa.Message, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Vencido_entra_pelo_cadastro_sem_o_desconto_e_cancelar_a_venda_solta_a_reserva()
    {
        var (pdv, venda, nuvem) = await IniciarAsync(diasValidade: 7, vencido: true);
        using var _ = pdv;
        var servico = Servico(pdv);

        var importado = await servico.ImportarOrcamentoAsync("321", Ct);
        Assert.Contains(ServicoVenda.MensagemOrcamentoVencido, importado.Aviso, StringComparison.Ordinal);
        var item = Assert.Single(servico.Atual!.ItensAtivos);
        Assert.Equal(12.90m, item.PrecoUnitario);
        Assert.Equal(25.80m, servico.Atual!.Total);

        var carlos = new LiberacaoConcedida(AutenticadorOperadorSimulado.Operadores.Single(o => o.Login == "carlos"), "Cliente desistiu", DateTimeOffset.UtcNow);
        await servico.CancelarVendaAsync("Cliente desistiu da compra", carlos, Ct);
        Assert.Contains(nuvem.Alteracoes, a => a.Metodo == HttpMethod.Delete && a.Rota == $"sync/consultas/orcamentos/{Orcamento:D}/reservar");
    }

    [AvaloniaFact]
    public async Task Outro_caixa_com_a_reserva_recusa_e_sem_resposta_importa_com_o_aviso()
    {
        var (pdv, venda, nuvem) = await IniciarAsync();
        using var _ = pdv;
        var servico = Servico(pdv);

        nuvem.Alterar = (_, _) => throw new ErroSyncException(
            HttpStatusCode.Conflict,
            new ErroApi("ORCAMENTO_INDISPONIVEL", "Orçamento indisponível.", JsonSerializer.SerializeToElement(new { motivo = "reservado", numero_caixa = 3 }), null),
            "Orçamento indisponível.");
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ImportarOrcamentoAsync("321", Ct));
        Assert.Equal("Orçamento ORC00321 está em uso no caixa 3: termine ou cancele a venda lá.", recusa.Message);
        Assert.Null(servico.Atual);

        nuvem.ForaDoAr = true;
        var importado = await servico.ImportarOrcamentoAsync("321", Ct);
        Assert.Contains(ServicoVenda.MensagemOrcamentoSemInternet, importado.Aviso, StringComparison.Ordinal);
        Assert.Equal(Orcamento, servico.Atual!.OrcamentoId);

        // F9 com o orçamento na venda: o Ctrl+Del tira (as linhas saem canceladas).
        venda.OrcamentoCommand.Execute(null);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel { PodeTirar: true }, "F9 com o orçamento");
        pdv.Tecla(Key.Delete, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "orçamento retirado");
        Assert.Null(servico.Atual!.OrcamentoId);
        Assert.Empty(servico.Atual!.ItensAtivos);
    }

    [AvaloniaFact]
    public async Task Sem_a_chave_da_loja_o_F9_bipa_e_o_orc_vai_para_a_pesquisa()
    {
        var nuvem = new ClienteSyncOrcamentos();
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncOrcamentos.Registrar(nuvem));
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await GravarOrcamentoAsync(pdv);
        var servico = Servico(pdv);

        Assert.False(venda.TemAcao(AcoesAtalho.PedidosOrcamentos));
        Assert.False(await servico.OrcamentoDisponivelAsync(Ct));
        var desligada = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ImportarOrcamentoAsync("321", Ct));
        Assert.Equal(ServicoVenda.MensagemOrcamentoDesligado, desligada.Message);

        // O F9 (habilitado no mapa da empresa) bipa com "Ação indisponível" e não abre nada: falta a chave da loja.
        await HabilitarF9Async(pdv);
        await venda.RecarregarAtalhosAsync();
        var bipes = pdv.Servicos.GetRequiredService<ServicoAtalhos>().Bipes;
        pdv.Tecla(Key.F9);
        await pdv.EsperarAsync(() => venda.Mensagem is not null, "F9 recusado");
        Assert.Null(venda.Dialogo);
        Assert.StartsWith(VendaViewModel.MensagemAcaoIndisponivel, venda.Mensagem, StringComparison.Ordinal);
        Assert.Equal(bipes + 1, pdv.Servicos.GetRequiredService<ServicoAtalhos>().Bipes);

        // O ORC + código é um texto qualquer: vai para a pesquisa de produto, sem nenhuma chamada à nuvem.
        await pdv.EntrarCodigoAsync("ORC00321");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoPesquisaViewModel, "pesquisa do ORC");
        Assert.Empty(nuvem.Alteracoes);
        Assert.Empty(nuvem.Consultas);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "pesquisa fechada");

        // A pergunta do início: só com as duas chaves.
        await ConfigurarAsync(pdv, ChavesConfiguracao.SolicitaIdOrcamento, "true");
        Assert.False(await servico.PerguntaOrcamentoNoInicioAsync(Ct));
        await ConfigurarAsync(pdv, ChavesConfiguracao.OrcamentoPdv, "true");
        Assert.True(await servico.PerguntaOrcamentoNoInicioAsync(Ct));
        await venda.RecarregarAtalhosAsync();
        Assert.True(venda.TemAcao(AcoesAtalho.PedidosOrcamentos));

        // Com a pergunta, o primeiro código abre o "Nº do orçamento"; o Enter vazio segue sem orçamento e inclui o item.
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel, "pergunta do orçamento");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "item sem orçamento");
        Assert.Null(servico.Atual!.OrcamentoId);
    }

    [AvaloniaFact]
    public async Task Terminal_real_sem_a_onda_R5_anunciada_nao_tem_orcamento_nem_com_a_chave_e_sem_o_convertido_nao_grava_o_evento()
    {
        var (pdv, venda, nuvem) = await IniciarAsync();
        using var _ = pdv;
        var servico = Servico(pdv);
        await ConfigurarAsync(pdv, ChavesConfiguracao.SolicitaIdOrcamento, "true");
        // A API de antes do PR-29: sem o orcamento.criado_no_caixa (nem o convertido).
        const string SemR5 = """{"venda.finalizada":[1,2,3],"venda.cancelada":[1],"caixa.aberto":[1],"caixa.fechado":[1]}""";
        await AnunciarAsync(pdv, SemR5);
        await venda.RecarregarAtalhosAsync();

        Assert.True(await servico.OrcamentoNaLojaAsync(Ct));
        Assert.False(await servico.OrcamentoDisponivelAsync(Ct));
        Assert.False(await servico.PerguntaOrcamentoNoInicioAsync(Ct));
        Assert.False(venda.TemAcao(AcoesAtalho.PedidosOrcamentos));
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ImportarOrcamentoAsync("321", Ct));
        Assert.Equal(ServicoVenda.MensagemOrcamentoIndisponivel, recusa.Message);
        await pdv.EntrarCodigoAsync("ORC00321");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoPesquisaViewModel, "pesquisa do ORC");
        Assert.Empty(nuvem.Alteracoes);
        Assert.Empty(nuvem.Consultas);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "pesquisa fechada");

        // A onda anunciada sem o orcamento.convertido: importa, mas a finalização não grava o evento (a venda leva o
        // orcamento_id e o ERP fica com a conversão pendente).
        await AnunciarAsync(pdv, SemR5.Replace("}", ""","orcamento.criado_no_caixa":[1]}""", StringComparison.Ordinal));
        nuvem.Consultar = _ => NaNuvem();
        await servico.ImportarOrcamentoAsync("321", Ct);
        await FinalizarEmDinheiroAsync(pdv, venda);
        var eventos = await EventosAsync(pdv);
        var finalizada = Assert.Single(eventos, e => e.Tipo == "venda.finalizada");
        Assert.Equal(Orcamento.ToString("D"), JsonNode.Parse(finalizada.Payload)!["vendas"]!["orcamento_id"]!.GetValue<string>());
        Assert.DoesNotContain(eventos, e => e.Tipo == "orcamento.convertido");
    }

    [AvaloniaFact]
    public async Task F9_com_o_numero_digitado_e_Enter_importa()
    {
        var (pdv, venda, nuvem) = await IniciarAsync();
        using var _ = pdv;
        nuvem.Consultar = _ => NaNuvem();
        await HabilitarF9Async(pdv);
        await venda.RecarregarAtalhosAsync();

        pdv.Tecla(Key.F9);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel, $"F9 abre a importação ({venda.Mensagem})");
        await pdv.EsperarFocoAsync("CampoCodigoOrcamento");
        pdv.Digitar("321");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Itens.Count == 1, "orçamento importado pelo F9");

        Assert.Equal(Orcamento, Servico(pdv).Atual!.OrcamentoId);
        Assert.Equal("Orçamento ORC00321 importado (1 item(ns)).", venda.Mensagem);
        // O canal único: a consulta antes, a reserva depois.
        Assert.Equal($"sync/consultas/orcamentos/321", nuvem.Consultas[0]);
        Assert.Contains(nuvem.Alteracoes, a => a.Metodo == HttpMethod.Post);
    }

    [AvaloniaFact]
    public async Task F9_escolhido_na_lista_com_a_seta_e_Enter_importa_sem_digitar()
    {
        var (pdv, venda, nuvem) = await IniciarAsync();
        using var _ = pdv;
        nuvem.Consultar = _ => NaNuvem();
        await HabilitarF9Async(pdv);
        await venda.RecarregarAtalhosAsync();

        pdv.Tecla(Key.F9);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel, $"F9 abre a importação ({venda.Mensagem})");
        await pdv.EsperarFocoAsync("CampoCodigoOrcamento");
        var dialogo = (DialogoOrcamentoViewModel)venda.Dialogo!;
        Assert.Equal(321, Assert.Single(dialogo.Abertos).Codigo);

        // A seta (no campo do número, que tem o foco) marca o primeiro da lista e põe o ORC + número no campo; o Enter importa.
        pdv.Tecla(Key.Down);
        Assert.Equal((321, "ORC00321"), (dialogo.Selecionado?.Codigo, dialogo.Codigo));
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Itens.Count == 1, "orçamento importado pela lista do F9");

        Assert.Equal(Orcamento, Servico(pdv).Atual!.OrcamentoId);
        Assert.Equal("Orçamento ORC00321 importado (1 item(ns)).", venda.Mensagem);
        Assert.Contains(nuvem.Alteracoes, a => a.Metodo == HttpMethod.Post);
    }

    [AvaloniaFact]
    public async Task Pergunta_do_inicio_importa_pergunta_os_cascos_de_cada_retornavel_e_so_depois_inclui_o_codigo_lido()
    {
        var (pdv, venda, nuvem) = await IniciarAsync(comCerveja: true);
        using var _ = pdv;
        var servico = Servico(pdv);
        nuvem.Consultar = _ => NaNuvem();
        await ConfigurarAsync(pdv, ChavesConfiguracao.SolicitaIdOrcamento, "true");

        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarFocoAsync("CampoCodigoOrcamento");
        pdv.Digitar("321");
        pdv.Tecla(Key.Enter);

        // A cerveja retornável do orçamento pergunta os "Cascos trazidos" (PDV 10.12) antes do GELO lido.
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        var cascos = Assert.IsType<DialogoCascosViewModel>(venda.Dialogo);
        await cascos.Carregando;
        var cerveja = Assert.Single(servico.Atual!.ItensAtivos, i => i.ProdutoId == Cerveja600);
        Assert.Equal(2, servico.Atual!.ItensAtivos.Count());
        cascos.Valor = "2";
        pdv.Tecla(Key.Enter);

        await pdv.EsperarAsync(() => venda.Dialogo is null && servico.Atual!.ItensAtivos.Count() == 3, "GELO lido depois dos cascos");
        Assert.Equal(Gelo, servico.Atual!.ItensAtivos.Last().ProdutoId);
        Assert.Null(servico.Atual!.ItensAtivos.Last().Orcamento);
        Assert.DoesNotContain(servico.Atual!.ItensAtivos, i => i.EhCasco);
        Assert.Equal(2m, servico.Atual!.Itens.Single(i => i.Sequencia == cerveja.Sequencia).Quantidade);
    }

    [AvaloniaFact]
    public async Task Versao_nova_no_erp_recusa_antes_de_reservar()
    {
        var (pdv, _, nuvem) = await IniciarAsync();
        using var __ = pdv;
        nuvem.Consultar = _ => NaNuvem(versao: 2);

        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => Servico(pdv).ImportarOrcamentoAsync("321", Ct));
        Assert.Equal(ServicoVenda.MensagemOrcamentoAlterado("ORC00321"), recusa.Message);
        Assert.Empty(nuvem.Alteracoes);
        Assert.Null(Servico(pdv).Atual);
    }

    [AvaloniaFact]
    public async Task Consulta_com_a_reserva_de_outro_caixa_recusa_sem_tentar_reservar()
    {
        var (pdv, _, nuvem) = await IniciarAsync();
        using var __ = pdv;
        nuvem.Consultar = _ => Resposta(versao: 1, caixaDaReserva: 3, propria: false);

        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => Servico(pdv).ImportarOrcamentoAsync("321", Ct));
        Assert.Equal("Orçamento ORC00321 está em uso no caixa 3: termine ou cancele a venda lá.", recusa.Message);
        Assert.Empty(nuvem.Alteracoes);

        // Convertido no ERP (o espelho ainda não sabe): também recusa.
        nuvem.Consultar = _ => Resposta(versao: 1, caixaDaReserva: null, status: "convertido");
        recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => Servico(pdv).ImportarOrcamentoAsync("321", Ct));
        Assert.Equal("Orçamento ORC00321 já foi convertido em venda.", recusa.Message);
        Assert.Empty(nuvem.Alteracoes);
    }

    [AvaloniaFact]
    public async Task Reserva_sem_resposta_que_a_consulta_confirma_importa_sem_o_aviso_e_a_de_outro_caixa_recusa()
    {
        var (pdv, _, nuvem) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);
        // O POST cai (o prazo estourou); a consulta de depois mostra a reserva deste caixa.
        nuvem.Alterar = (_, _) => throw new HttpRequestException("Prazo estourado.");
        var consultas = 0;
        nuvem.Consultar = _ => Interlocked.Increment(ref consultas) == 1 ? NaNuvem() : Resposta(versao: 2);

        var importado = await servico.ImportarOrcamentoAsync("321", Ct);
        Assert.Null(importado.Aviso);
        Assert.Equal(Orcamento, servico.Atual!.OrcamentoId);
        Assert.Equal(2, nuvem.Consultas.Count);

        await servico.CancelarVendaAsync("Cliente desistiu da compra", new LiberacaoConcedida(
            AutenticadorOperadorSimulado.Operadores.Single(o => o.Login == "carlos"), "Teste", DateTimeOffset.UtcNow), Ct);

        // Agora a consulta de depois mostra a reserva de outro caixa (pegou lá no meio tempo): recusa, nada entra.
        consultas = 0;
        nuvem.Consultar = _ => Interlocked.Increment(ref consultas) == 1 ? NaNuvem() : Resposta(versao: 2, caixaDaReserva: 4, propria: false);
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ImportarOrcamentoAsync("321", Ct));
        Assert.Equal("Orçamento ORC00321 está em uso no caixa 4: termine ou cancele a venda lá.", recusa.Message);
        Assert.Null(servico.Atual?.OrcamentoId);
    }

    [AvaloniaFact]
    public async Task Orcamento_com_evento_pendente_no_caixa_importa_sem_consultar_a_nuvem_com_o_aviso()
    {
        var (pdv, _, nuvem) = await IniciarAsync();
        using var __ = pdv;
        nuvem.Consultar = _ => NaNuvem();
        await using (var db = Banco(pdv))
        {
            var agora = DateTimeOffset.UtcNow;
            db.EventosSaida.Add(new EventoSaida
            {
                Id = Guid.CreateVersion7(),
                SequenciaTerminal = 900_001,
                Tipo = "orcamento.criado_no_caixa",
                AgregadoTipo = "orcamento",
                AgregadoId = Orcamento,
                OcorridoEm = agora,
                CriadoEm = agora,
                PayloadSha256 = new string('0', 64),
            });
            await db.SaveChangesAsync(Ct);
        }

        var importado = await Servico(pdv).ImportarOrcamentoAsync("321", Ct);
        Assert.Contains(ServicoVenda.MensagemOrcamentoNaoEnviado, importado.Aviso, StringComparison.Ordinal);
        Assert.Empty(nuvem.Consultas);
        Assert.Empty(nuvem.Alteracoes);
    }

    [AvaloniaFact]
    public async Task O_mesmo_orcamento_nao_entra_em_duas_vendas_do_caixa()
    {
        var (pdv, _, nuvem) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);
        nuvem.Consultar = _ => NaNuvem();

        await servico.ImportarOrcamentoAsync("321", Ct);
        var suspensa = await servico.SuspenderAsync(Ct);
        Assert.Null(servico.Atual);

        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ImportarOrcamentoAsync("ORC00321", Ct));
        Assert.Equal(
            $"Orçamento ORC00321 está na venda suspensa nº {suspensa.NumeroExibicao}: recupere-a (Ctrl+Shift+Espaço) ou cancele-a antes.",
            recusa.Message);
        // A recusa veio antes da nuvem: só a reserva da primeira importação foi pedida.
        Assert.Single(nuvem.Alteracoes, a => a.Metodo == HttpMethod.Post);
        Assert.True(servico.Atual is null || servico.Atual.OrcamentoId is null);
    }

    [AvaloniaFact]
    public async Task Importa_o_cliente_ativo_do_espelho_e_as_observacoes_e_sem_cliente_o_nome_vai_para_a_nota()
    {
        var (pdv, _, nuvem) = await IniciarAsync(ajustar: o =>
        {
            o.PessoaId = Pessoa;
            o.Observacoes = "Entregar no portão dos fundos";
            o.CondicoesPagamento = "50% no pedido";
        });
        using var __ = pdv;
        var servico = Servico(pdv);
        nuvem.Consultar = _ => NaNuvem();
        await using (var db = Banco(pdv))
        {
            var agora = DateTimeOffset.UtcNow;
            db.Pessoas.Add(new PessoaRegistro
            {
                Id = Pessoa,
                Codigo = 77,
                Tipo = "PF",
                Nome = "CLIENTE DE TESTE",
                CpfCnpj = "52998224725",
                Ativa = true,
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
            await db.SaveChangesAsync(Ct);
        }

        await servico.ImportarOrcamentoAsync("321", Ct);
        var atual = servico.Atual!;
        Assert.Equal((Pessoa, "52998224725"), (atual.ClienteId, atual.CpfCnpjNota));
        Assert.Equal("Entregar no portão dos fundos\nCondições de pagamento: 50% no pedido", atual.Observacao);

        // A pessoa inativa (ou fora do espelho): o nome do orçamento vai para a nota, sem cliente.
        await servico.CancelarVendaAsync("Cliente desistiu da compra", new LiberacaoConcedida(
            AutenticadorOperadorSimulado.Operadores.Single(o => o.Login == "carlos"), "Teste", DateTimeOffset.UtcNow), Ct);
        await using (var db = Banco(pdv))
        {
            var pessoa = await db.Pessoas.SingleAsync(p => p.Id == Pessoa, Ct);
            pessoa.Ativa = false;
            await db.SaveChangesAsync(Ct);
        }

        await servico.ImportarOrcamentoAsync("321", Ct);
        Assert.Equal((null, null, "CLIENTE DE TESTE"), (servico.Atual!.ClienteId, servico.Atual!.CpfCnpjNota, servico.Atual!.NomeNota));
    }

    [AvaloniaFact]
    public async Task Ctrl_Del_solta_a_reserva_e_a_venda_que_segue_sem_o_orcamento_sai_sem_o_vinculo()
    {
        var (pdv, venda, nuvem) = await IniciarAsync();
        using var _ = pdv;
        var servico = Servico(pdv);
        nuvem.Consultar = _ => NaNuvem();
        await servico.ImportarOrcamentoAsync("321", Ct);

        venda.OrcamentoCommand.Execute(null);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel { PodeTirar: true }, "F9 com o orçamento");
        pdv.Tecla(Key.Delete, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "orçamento retirado");
        Assert.Equal(VendaViewModel.MensagemOrcamentoRetirado, venda.Mensagem);
        await pdv.EsperarAsync(
            () => nuvem.Alteracoes.Contains((HttpMethod.Delete, $"sync/consultas/orcamentos/{Orcamento:D}/reservar")), "DELETE da reserva");

        // Um avulso e a finalização: nenhuma linha leva o item do orçamento (o cancelado também não) e não há convertido.
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => servico.Atual!.ItensAtivos.Count() == 1, "avulso");
        await FinalizarEmDinheiroAsync(pdv, venda);
        var eventos = await EventosAsync(pdv);
        var payload = JsonNode.Parse(Assert.Single(eventos, e => e.Tipo == "venda.finalizada").Payload)!;
        Assert.Null(payload["vendas"]!["orcamento_id"]);
        var linhas = payload["itens_venda"]!.AsArray();
        Assert.Equal(2, linhas.Count);
        Assert.All(linhas, l => Assert.Null(l!["item_orcamento_id"]));
        Assert.DoesNotContain(eventos, e => e.Tipo == "orcamento.convertido");

        await using var banco = Banco(pdv);
        var auditoria = await banco.LogAuditoriaLocal.AsNoTracking().Where(l => l.Acao == "item_cancelado").ToListAsync(Ct);
        var cancelado = Assert.Single(auditoria);
        Assert.Contains("(orçamento ORC00321 removido)", cancelado.Descricao, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Ctrl_Del_segue_a_regra_do_F4_e_o_supervisor_libera_com_a_auditoria()
    {
        var (pdv, venda, nuvem) = await IniciarAsync();
        using var _ = pdv;
        var servico = Servico(pdv);
        nuvem.Consultar = _ => NaNuvem();
        await ConfigurarAsync(pdv, ChavesConfiguracao.CancelarItemExigeSupervisor, "true");
        await servico.ImportarOrcamentoAsync("321", Ct);

        // Pelo serviço, sem a liberação, recusa (a tela não é a única porta).
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.RemoverOrcamentoAsync(ct: Ct));
        Assert.Equal(ServicoCaixa.MensagemSemPermissao, recusa.Message);
        Assert.Equal(Orcamento, servico.Atual!.OrcamentoId);

        venda.OrcamentoCommand.Execute(null);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel { PodeTirar: true }, "F9 com o orçamento");
        pdv.Tecla(Key.Delete, RawInputModifiers.Control);
        await pdv.EsperarAsync(
            () => venda.Dialogo is DialogoLiberacaoViewModel { Pedido.Permissao: PermissoesPdv.CancelarItem }, "liberação do Ctrl+Del");
        var dialogo = (DialogoLiberacaoViewModel)venda.Dialogo!;
        dialogo.Pedido.Usuario = "2";
        dialogo.Pedido.Pin = "4321";
        dialogo.Pedido.Motivo = "Cliente desistiu do orçamento";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && servico.Atual!.OrcamentoId is null, "orçamento retirado com liberação");
        Assert.Empty(servico.Atual!.ItensAtivos);

        await using var banco = Banco(pdv);
        var carlos = AutenticadorOperadorSimulado.Operadores.Single(o => o.Login == "carlos").Id;
        var cancelado = Assert.Single(await banco.LogAuditoriaLocal.AsNoTracking().Where(l => l.Acao == "item_cancelado").ToListAsync(Ct));
        Assert.Equal(carlos, cancelado.AutorizadoPorId);
        Assert.EndsWith("com liberação de CARLOS", cancelado.Descricao, StringComparison.Ordinal);
        var liberacao = Assert.Single(await banco.LogAuditoriaLocal.AsNoTracking().Where(l => l.Acao == "liberacao").ToListAsync(Ct));
        Assert.Equal((carlos, "Cliente desistiu do orçamento", servico.Atual!.Id), (liberacao.AutorizadoPorId, liberacao.Motivo, liberacao.RegistroId));
    }

    [Theory]
    [InlineData("ORC00321", 321)]
    [InlineData("orc321", 321)]
    [InlineData("00321", 321)]
    [InlineData("ORC", null)]
    [InlineData("ORC0", null)]
    [InlineData("ORC12A", null)]
    [InlineData("99999999999", null)]
    public void Le_o_codigo_do_orcamento(string lido, int? esperado) => Assert.Equal(esperado, ServicoVenda.LerCodigoOrcamento(lido));
}
