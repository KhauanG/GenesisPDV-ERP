using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Atalhos;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Acesso;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// Lote no caixa (PDV 10.8, 27.3; 10.10, os critérios do lote; Fase 3, F3-B20), só pelo teclado: a lista dos lotes da loja
/// em FEFO com o destaque, o lote escolhido e o digitado (o da lista sem maiúsculas, o não cadastrado com o aviso), o
/// vencido com a liberação (a MARIA da demonstração não tem <c>pdv.venda.vender_vencido</c>; o CARLOS libera, o Supervisor
/// de caixa e o Encarregado não) ou só com o motivo, o vencido na virada da meia-noite com a lista aberta, o aviso do
/// saldo (a soma das linhas do lote, também depois do F3 e do "+"), o combo com componente de lote, o <c>Alt+V</c> com os
/// filtros e o aviso do produto sem "Solicita Lote PDV" (só com a chave ligada); sem o recurso da onda, nada disso (vende
/// como o 0.13.0). Massa inventada com as datas relativas ao "hoje" do caixa.
/// </summary>
public class LoteTelasTests
{
    private static readonly Guid Iogurte = Guid.Parse("019a0001-0000-7000-8000-000000000430");
    private static readonly Guid Requeijao = Guid.Parse("019a0001-0000-7000-8000-000000000431");
    private static readonly Guid Un = Guid.Parse("019a0006-0000-7000-8000-000000000001");
    private static readonly Guid Estoque = Guid.Parse("019a0007-0000-7000-8000-000000000430");
    private static readonly Guid Vendavel = Guid.Parse("019a0007-0000-7000-8000-000000000431");
    private static readonly Guid LoteA = Guid.Parse("019a0008-0000-7000-8000-00000000000a");
    private static readonly Guid LoteF = Guid.Parse("019a0008-0000-7000-8000-00000000000f");
    private static readonly Guid LoteB = Guid.Parse("019a0008-0000-7000-8000-00000000000b");
    private static readonly Guid LoteC = Guid.Parse("019a0008-0000-7000-8000-00000000000c");
    private static readonly Guid LoteD = Guid.Parse("019a0008-0000-7000-8000-00000000000d");
    private static readonly Guid LoteH = Guid.Parse("019a0008-0000-7000-8000-000000000011");
    private static readonly Guid LoteI = Guid.Parse("019a0008-0000-7000-8000-000000000012");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Relógio que o teste avança (a virada da meia-noite no fuso da loja).</summary>
    private sealed class RelogioAjustavel(DateTimeOffset agora) : IRelogio
    {
        public DateTimeOffset Agora { get; set; } = agora;
    }

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    /// <summary>
    /// O "IOGURTE NATURAL 170G" (3,50, "Solicita Lote PDV") com os lotes da 10.10 em datas relativas a hoje: L-A (vencido há 5
    /// dias, saldo 4), L-F (vence hoje, 3), L-B (5 dias, 2), L-C (20 dias, do estoque da loja, sem saldo) e L-D (sem validade,
    /// 6); o "REQUEIJÃO 200G" (8,90, sem "Solicita Lote") com L-H (vencido, saldo 0) e L-I (3 dias, 5).
    /// </summary>
    private static async Task CadastrarAsync(AmbienteUi pdv, bool avisoVencimento = false)
    {
        var hoje = pdv.Servicos.GetRequiredService<ServicoVenda>().Hoje;
        var agora = DateTimeOffset.UtcNow;
        ProdutoLoteRegistro Lote(Guid id, Guid produto, string codigo, int? dias, Guid? estoque = null) => new()
        {
            Id = id,
            ProdutoId = produto,
            Lote = codigo,
            Validade = dias is { } d ? hoje.AddDays(d) : null,
            EstoqueId = estoque,
            Ativo = true,
        };
        var linhas = new List<LinhaEspelho>
        {
            new LojaRegistro { Id = CatalogoDemonstracao.LojaDemonstracao, Codigo = 1, Nome = "Loja demonstração", EstoqueId = Estoque },
            new TipoEstoqueRegistro { Id = Vendavel, Nome = "Disponível", Vendavel = true, Padrao = true, Ativo = true },
            new ProdutoRegistro
            {
                Id = Iogurte, Codigo = 430, CodigoInterno = "0430", Nome = "IOGURTE NATURAL 170G", UnidadeId = Un, PrecoVenda = 3.50m, SolicitaLotePdv = true,
            },
            new ProdutoRegistro { Id = Requeijao, Codigo = 431, CodigoInterno = "0431", Nome = "REQUEIJÃO 200G", UnidadeId = Un, PrecoVenda = 8.90m },
            Lote(LoteA, Iogurte, "L-A", -5),
            Lote(LoteF, Iogurte, "L-F", 0),
            Lote(LoteB, Iogurte, "L-B", 5),
            Lote(LoteC, Iogurte, "L-C", 20, Estoque),
            Lote(LoteD, Iogurte, "L-D", null),
            Lote(LoteH, Requeijao, "L-H", -10),
            Lote(LoteI, Requeijao, "L-I", 3),
        };
        if (avisoVencimento)
        {
            linhas.Add(new ConfiguracaoRegistro
            {
                Id = Guid.CreateVersion7(),
                Escopo = "empresa",
                Chave = ChavesConfiguracao.AvisoVencimento,
                Valor = "true",
            });
            linhas.Add(new ConfiguracaoRegistro
            {
                Id = Guid.CreateVersion7(),
                Escopo = "empresa",
                Chave = ChavesConfiguracao.AvisoVencimentoDias,
                Valor = "7",
            });
        }

        foreach (var linha in linhas)
        {
            linha.CriadoEm = linha.AtualizadoEm = agora;
            linha.Versao = 1;
        }

        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(linhas, Ct);
        await using var db = Banco(pdv);
        SaldoLoteRegistro Saldo(Guid lote, Guid produto, decimal quantidade) => new()
        {
            Id = Guid.CreateVersion7(),
            EstoqueId = Estoque,
            ProdutoId = produto,
            LoteId = lote,
            TipoEstoqueId = Vendavel,
            Quantidade = quantidade,
            Versao = 1,
            CriadoEm = agora,
            AtualizadoEm = agora,
        };
        db.Set<SaldoLoteRegistro>().AddRange(
            Saldo(LoteA, Iogurte, 4m), Saldo(LoteF, Iogurte, 3m), Saldo(LoteB, Iogurte, 2m), Saldo(LoteD, Iogurte, 6m),
            Saldo(LoteH, Requeijao, 0m), Saldo(LoteI, Requeijao, 5m));
        await db.SaveChangesAsync(Ct);
    }

    private static async Task<List<LogAuditoriaLocal>> AuditoriaAsync(AmbienteUi pdv, string acao)
    {
        await using var db = Banco(pdv);
        return await db.LogAuditoriaLocal.AsNoTracking().Where(l => l.Acao == acao).ToListAsync(Ct);
    }

    private static void PerfilDaMaria(AmbienteUi pdv, Func<IReadOnlySet<string>, IEnumerable<string>> mudar)
    {
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var maria = sessao.Operador!;
        sessao.Operador = maria with { Permissoes = new HashSet<string>(mudar(maria.Permissoes ?? new HashSet<string>()), StringComparer.Ordinal) };
    }

    private static async Task<DialogoLoteViewModel> BiparAsync(AmbienteUi pdv, VendaViewModel venda, string codigo)
    {
        await pdv.EntrarCodigoAsync(codigo);
        await pdv.EsperarFocoAsync("CampoLote");
        return Assert.IsType<DialogoLoteViewModel>(venda.Dialogo);
    }

    private static async Task FinalizarAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");
    }

    [AvaloniaFact]
    public async Task A_lista_mostra_os_lotes_em_FEFO_e_o_escolhido_e_o_digitado_vao_no_item_e_no_evento()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);

        var lista = await BiparAsync(pdv, venda, "0430");
        // A ordem e o destaque da regra 8 e 9 (o prazo do âmbar padrão é 30 dias: o L-C, com 20, também fica âmbar).
        Assert.Equal(["L-A", "L-F", "L-B", "L-C", "L-D"], lista.Linhas.Select(l => l.Codigo));
        Assert.Equal([true, false, false, false, false], lista.Linhas.Select(l => l.Vencido));
        Assert.Equal(["vencido há 5 dias", "vence hoje", "5 dias", "20 dias", ""], lista.Linhas.Select(l => l.Dias));
        Assert.Equal(["4", "3", "2", "0", "6"], lista.Linhas.Select(l => l.Saldo));
        pdv.Captura("95-lote-lista");

        // ↓↓ e Enter: o L-B.
        pdv.Tecla(Key.Down);
        pdv.Tecla(Key.Down);
        Assert.Equal("L-B", lista.Selecionado!.Codigo);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "L-B incluído");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        Assert.Equal(new LoteItem(LoteB, "L-B", servico.Hoje.AddDays(5)), servico.Atual!.Itens[0].Lote);
        Assert.Contains("Lote L-B", venda.Mensagem, StringComparison.Ordinal);

        // O texto "l-b " escolhe o L-B (com o id); "X99" entra como não cadastrado, com o aviso.
        lista = await BiparAsync(pdv, venda, "0430");
        lista.Texto = "l-b ";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "texto do L-B");
        Assert.Equal(servico.Atual!.Itens[0].Lote, servico.Atual!.Itens[1].Lote);
        lista = await BiparAsync(pdv, venda, "0430");
        lista.Texto = "X99";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "X99");
        Assert.Equal(new LoteItem(null, "X99", null), servico.Atual!.Itens[2].Lote);
        Assert.Equal("Lote não cadastrado: X99", venda.AlertaLote);
        Assert.Equal("Lote não cadastrado: X99", pdv.Texto("TextoAlertaLote"));

        // Esc na lista não inclui nada.
        await BiparAsync(pdv, venda, "0430");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "Esc");
        Assert.Equal(3, servico.Atual!.Itens.Count);

        await FinalizarAsync(pdv, venda);
        await using var banco = Banco(pdv);
        var evento = await banco.EventosSaida.SingleAsync(e => e.Tipo == "venda.finalizada", Ct);
        var itens = JsonNode.Parse(evento.Payload)!["itens_venda"]!.AsArray();
        var validadeB = servico.Hoje.AddDays(5).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
        Assert.Equal(
            [(LoteB.ToString(), "L-B", validadeB), (LoteB.ToString(), "L-B", validadeB), (null, "X99", null)],
            itens.Select(i => (i!["lote_id"]?.GetValue<string>(), i["lote"]!.GetValue<string>(), i["validade_lote"]?.GetValue<string>())));
    }

    [AvaloniaFact]
    public async Task O_lote_vencido_pede_a_liberacao_de_quem_tem_a_permissao_e_com_ela_so_o_motivo()
    {
        // O SUPERVISOR (Supervisor de caixa) e o ENCARREGADO têm pdv.supervisor, mas não pdv.venda.vender_vencido.
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: AutenticadorComExtras.Registrar);
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        Assert.False(pdv.Servicos.GetRequiredService<SessaoTerminal>().Operador!.Tem(PermissoesPdv.VenderVencido));
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        // A MARIA sem a permissão: Enter no L-A pede o supervisor; Esc não inclui nada.
        await BiparAsync(pdv, venda, "0430");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.VenderVencido, liberacao.Pedido.Permissao);
        Assert.Contains("L-A", liberacao.Pedido.Titulo, StringComparison.Ordinal);
        // O PIN da própria MARIA é recusado (o supervisor não pode ser o operador) e nada é incluído.
        liberacao.Pedido.Usuario = "1";
        liberacao.Pedido.Pin = "1234";
        liberacao.Pedido.Motivo = "Tentativa sem a permissão";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => liberacao.Pedido.Erro is not null, "liberação negada");
        Assert.Equal(AutenticadorOffline.MensagemLiberadorProprio, liberacao.Pedido.Erro);
        Assert.Null(servico.Atual);
        // O PIN do Supervisor de caixa (pdv.supervisor sem pdv.venda.vender_vencido, regra 10 e 31.3): "Liberação negada".
        liberacao.Pedido.Usuario = "supervisor";
        liberacao.Pedido.Pin = AutenticadorComExtras.PinSupervisor;
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => liberacao.Pedido.Erro == AutenticadorOffline.MensagemLiberadorSemPermissao, "supervisor negado");
        Assert.Same(liberacao, venda.Dialogo);
        Assert.Null(servico.Atual);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "liberação cancelada");
        Assert.Null(servico.Atual);

        // O Encarregado também não tem a permissão.
        await BiparAsync(pdv, venda, "0430");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        liberacao.Pedido.Usuario = "encarregado";
        liberacao.Pedido.Pin = AutenticadorComExtras.PinEncarregado;
        liberacao.Pedido.Motivo = "Tentativa sem a permissão";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => liberacao.Pedido.Erro is not null, "encarregado negado");
        Assert.Equal(AutenticadorOffline.MensagemLiberadorSemPermissao, liberacao.Pedido.Erro);
        Assert.Null(servico.Atual);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "liberação cancelada de novo");
        Assert.Null(servico.Atual);

        // Com o PIN do CARLOS e o motivo: entra com o L-A, a auditoria com quem liberou e a liberação lote_vencido.
        await BiparAsync(pdv, venda, "0430");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Cliente ciente da validade";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "vencido liberado");
        var item = Assert.Single(servico.Atual!.Itens);
        Assert.Equal("L-A", item.Lote!.Codigo);
        Assert.Contains("CARLOS", venda.Mensagem, StringComparison.OrdinalIgnoreCase);
        var auditoria = Assert.Single(await AuditoriaAsync(pdv, "lote_vencido_liberado"));
        Assert.Equal(("Cliente ciente da validade", (Guid?)Guid.Parse("019a0003-0000-7000-8000-000000000002")), (auditoria.Motivo, auditoria.AutorizadoPorId));
        Assert.Equal("L-A", JsonNode.Parse(auditoria.Depois!)!["lote"]!.GetValue<string>());
        var linha = Assert.Single(servico.Atual!.Liberacoes);
        Assert.Equal((AcaoLiberacao.LoteVencido, (Guid?)item.Id), (linha.Acao, linha.ItemVendaId));

        // Com a permissão (como o Gerente), só o motivo: sem PIN e sem a linha em liberacoes.
        PerfilDaMaria(pdv, p => p.Append(PermissoesPdv.VenderVencido));
        await BiparAsync(pdv, venda, "0430");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoMotivoVencido");
        var motivo = Assert.IsType<DialogoMotivoVencidoViewModel>(venda.Dialogo);
        pdv.Tecla(Key.Enter);
        Assert.NotNull(motivo.Erro);
        motivo.Motivo = "Gerente no caixa";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "vencido com o motivo");
        Assert.Equal(2, servico.Atual!.ItensAtivos.Count());
        Assert.Single(servico.Atual!.Liberacoes);
        var semAutorizador = (await AuditoriaAsync(pdv, "lote_vencido_liberado")).Single(a => a.Motivo == "Gerente no caixa");
        Assert.Null(semAutorizador.AutorizadoPorId);

        await FinalizarAsync(pdv, venda);
        await using var banco = Banco(pdv);
        var payload = JsonNode.Parse((await banco.EventosSaida.SingleAsync(e => e.Tipo == "venda.finalizada", Ct)).Payload)!;
        var l = Assert.Single(payload["liberacoes"]!.AsArray())!;
        Assert.Equal(AcaoLiberacao.LoteVencido, l["acao"]!.GetValue<string>());
        Assert.Equal(item.Id.ToString(), l["item_venda_id"]!.GetValue<string>());
    }

    [AvaloniaFact]
    public async Task O_saldo_menor_que_o_da_venda_so_avisa()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);

        var lista = await BiparAsync(pdv, venda, "3*0430");
        Assert.Contains("um lote para a linha toda", lista.QuantidadeTexto, StringComparison.Ordinal);
        lista.Texto = "L-B";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "L-B com 3");
        Assert.Equal("Saldo do lote L-B: 2", venda.AlertaLote);
        Assert.False(venda.AlertaLoteVencido);
        Assert.Equal(3m, pdv.Servicos.GetRequiredService<ServicoVenda>().Atual!.Itens[0].Quantidade);

        // O L-C (do estoque da loja, sem saldo) também só avisa; o L-D (saldo 6) não.
        lista = await BiparAsync(pdv, venda, "0430");
        lista.Texto = "L-C";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "L-C");
        Assert.Equal("Saldo do lote L-C: 0", venda.AlertaLote);
        lista = await BiparAsync(pdv, venda, "0430");
        lista.Texto = "L-D";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "L-D");
        Assert.Null(venda.AlertaLote);
    }

    [AvaloniaFact]
    public async Task O_aviso_do_saldo_soma_as_linhas_do_lote_e_e_refeito_no_F3_e_no_mais()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        PerfilDaMaria(pdv, p => p.Append(PermissoesPdv.CancelarItem));
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        // 2 do L-B (saldo 2) cabem; uma segunda linha de 1 do L-B soma 3 na venda e avisa (regra 13).
        var lista = await BiparAsync(pdv, venda, "2*0430");
        lista.Texto = "L-B";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "2 do L-B");
        Assert.Null(venda.AlertaLote);
        lista = await BiparAsync(pdv, venda, "0430");
        lista.Texto = "L-B";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "mais 1 do L-B");
        Assert.Equal(2, servico.Atual!.ItensAtivos.Count());
        Assert.Equal("Saldo do lote L-B: 2", venda.AlertaLote);

        // O F3 (a janela do item chama o mesmo AlterarQuantidadeAsync) da primeira linha para 1: a soma volta a 2 e o aviso
        // do saldo sai da faixa.
        await venda.AlterarQuantidadeAsync(servico.Atual!.ObterItem(1), 1m);
        Assert.Null(venda.AlertaLote);

        // Com 1 do L-B na venda (sem aviso), o F3 da segunda linha para 5 passa do saldo (6 na venda): o aviso aparece.
        await venda.AlterarQuantidadeAsync(servico.Atual!.ObterItem(2), 5m);
        Assert.Equal("Saldo do lote L-B: 2", venda.AlertaLote);
        Assert.Equal("Saldo do lote L-B: 2", pdv.Texto("TextoAlertaLote"));
        await venda.AlterarQuantidadeAsync(servico.Atual!.ObterItem(2), 1m);
        Assert.Null(venda.AlertaLote);

        // O "+" na última linha (2 + 1 = 3 do L-B) também avisa; o "−" volta a caber.
        await pdv.EntrarCodigoAsync("+");
        await pdv.EsperarAsync(() => servico.Atual!.ObterItem(2).Quantidade == 2m, "+");
        Assert.Equal("Saldo do lote L-B: 2", venda.AlertaLote);
        await pdv.EntrarCodigoAsync("-");
        await pdv.EsperarAsync(() => servico.Atual!.ObterItem(2).Quantidade == 1m, "-");
        Assert.Null(venda.AlertaLote);

        // O aviso de outro tipo (o lote não cadastrado) fica na faixa quando a linha do L-B volta a caber no saldo.
        await venda.AlterarQuantidadeAsync(servico.Atual!.ObterItem(2), 2m);
        Assert.Equal("Saldo do lote L-B: 2", venda.AlertaLote);
        lista = await BiparAsync(pdv, venda, "0430");
        lista.Texto = "X99";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "X99");
        Assert.Equal("Lote não cadastrado: X99", venda.AlertaLote);
        await venda.AlterarQuantidadeAsync(servico.Atual!.ObterItem(2), 1m);
        Assert.Equal("Lote não cadastrado: X99", venda.AlertaLote);
    }

    [AvaloniaFact]
    public async Task O_lote_vencido_na_virada_da_meia_noite_com_a_lista_aberta_pede_a_liberacao()
    {
        // 23h58 de amanhã no fuso da loja (São Paulo, o padrão), sempre depois do relógio de verdade.
        var fuso = DiaOperacional.ObterFuso(DiaOperacional.FusoPadrao);
        var amanha = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, fuso).DateTime).AddDays(1);
        var antes = new DateTimeOffset(TimeZoneInfo.ConvertTimeToUtc(amanha.ToDateTime(new TimeOnly(23, 58)), fuso), TimeSpan.Zero);
        var relogio = new RelogioAjustavel(antes);
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: s => s.AddSingleton<IRelogio>(relogio));
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        Assert.Equal(amanha, servico.Hoje);
        await CadastrarAsync(pdv);

        // A lista abre às 23h58 com o L-F (vence hoje) em âmbar, não vencido.
        var lista = await BiparAsync(pdv, venda, "0430");
        var lf = lista.Linhas.Single(l => l.Codigo == "L-F");
        Assert.False(lf.Vencido);

        // O Enter vem às 00h01: o L-F já está vencido no fuso da loja e pede a liberação, em vez do erro do Core.
        relogio.Agora = antes.AddMinutes(3);
        Assert.Equal(amanha.AddDays(1), servico.Hoje);
        lista.Texto = "L-F";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.VenderVencido, liberacao.Pedido.Permissao);
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Virada do dia com o cliente no balcão";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "L-F liberado");
        Assert.Equal("L-F", Assert.Single(servico.Atual!.Itens).Lote!.Codigo);
        Assert.Single(servico.Atual!.Liberacoes);
    }

    [AvaloniaFact]
    public async Task O_combo_com_componente_que_solicita_lote_nao_abre_a_lista()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        // A primeira posição do KIT CHURRASCO (0510, sem alternativas) passa a "Solicita Lote PDV", com um lote.
        await using (var db = Banco(pdv))
        {
            var componente = await db.Set<ProdutoComponenteRegistro>().AsNoTracking()
                .Where(c => c.Tipo == "kit" && c.Ordem == 1 && db.Produtos.Any(k => k.Id == c.ProdutoId && k.CodigoInterno == "0510"))
                .Select(c => c.ComponenteId)
                .SingleAsync(Ct);
            var produto = await db.Produtos.SingleAsync(p => p.Id == componente, Ct);
            produto.SolicitaLotePdv = true;
            db.Set<ProdutoLoteRegistro>().Add(new ProdutoLoteRegistro
            {
                Id = Guid.CreateVersion7(),
                ProdutoId = componente,
                Lote = "L-K",
                Validade = null,
                Ativo = true,
                Versao = 1,
                CriadoEm = DateTimeOffset.UtcNow,
                AtualizadoEm = DateTimeOffset.UtcNow,
            });
            await db.SaveChangesAsync(Ct);
            Assert.True((await pdv.Servicos.GetRequiredService<CatalogoLocal>().ObterAsync(componente, Ct))!.SolicitaLote);
        }

        await pdv.EntrarCodigoAsync("0510");
        await pdv.EsperarAsync(() => venda.Itens.Count == 4, "kit churrasco");
        Assert.Null(venda.Dialogo);
        Assert.All(pdv.Servicos.GetRequiredService<ServicoVenda>().Atual!.Itens, i => Assert.Null(i.Lote));
        Assert.Null(venda.AlertaLote);
    }

    [AvaloniaFact]
    public async Task Alt_V_lista_os_lotes_com_os_filtros_e_o_aviso_do_produto_sem_solicita_lote()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv, avisoVencimento: true);
        Assert.True(venda.TemAcao(AcoesAtalho.ProdutosVencidos));

        pdv.Tecla(Key.V, RawInputModifiers.Alt);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoProdutosVencidosViewModel, "Alt+V");
        var vencidos = Assert.IsType<DialogoProdutosVencidosViewModel>(venda.Dialogo);
        Assert.Equal(["L-A"], vencidos.Linhas.Select(l => l.Codigo));
        Assert.Equal("IOGURTE NATURAL 170G", vencidos.Linhas[0].Produto);
        pdv.Tecla(Key.P);
        await pdv.EsperarAsync(() => vencidos.Filtro == FiltroVencidos.AVencer, "a vencer");
        // Com o prazo de 7 dias: o L-F (hoje), o L-I (3) e o L-B (5); o L-H, vencido e sem saldo, fica fora.
        Assert.Equal(["L-F", "L-I", "L-B"], vencidos.Linhas.Select(l => l.Codigo));
        Assert.Equal("Vencem em até 7 dias", vencidos.FiltroTexto);
        pdv.Captura("96-produtos-vencidos");
        pdv.Tecla(Key.T);
        await pdv.EsperarAsync(() => vencidos.Linhas.Count == 6, "todos");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "volta");

        // O REQUEIJÃO (sem "Solicita Lote PDV") avisa do L-I em âmbar, não do L-H (vencido, saldo 0), e não pede lote.
        await pdv.EntrarCodigoAsync("0431");
        Assert.Null(venda.Dialogo);
        Assert.Contains("REQUEIJÃO 200G: Lote L-I vence em 3 dias", venda.AlertaLote, StringComparison.Ordinal);
        Assert.False(venda.AlertaLoteVencido);
        Assert.Null(pdv.Servicos.GetRequiredService<ServicoVenda>().Atual!.Itens[0].Lote);
    }

    [AvaloniaFact]
    public async Task Com_o_aviso_de_vencimento_desligado_o_produto_sem_solicita_lote_nao_avisa()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        // A chave pdv.aviso_vencimento fica no padrão (desligada), com o recurso da onda ligado (o Alt+V existe).
        await CadastrarAsync(pdv);
        Assert.True(venda.TemAcao(AcoesAtalho.ProdutosVencidos));

        await pdv.EntrarCodigoAsync("0431");
        Assert.Null(venda.Dialogo);
        Assert.Single(pdv.Servicos.GetRequiredService<ServicoVenda>().Atual!.Itens);
        Assert.Null(venda.AlertaLote);
        Assert.False(venda.AlertaLoteVencido);
    }

    [AvaloniaFact]
    public async Task Sem_o_recurso_da_onda_o_produto_com_lote_vende_sem_lista_e_o_Alt_V_bipa()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv, avisoVencimento: true);
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        await venda.RecarregarAtalhosAsync();
        Assert.False(venda.TemAcao(AcoesAtalho.ProdutosVencidos));

        await pdv.EntrarCodigoAsync("0430");
        Assert.Null(venda.Dialogo);
        var item = Assert.Single(pdv.Servicos.GetRequiredService<ServicoVenda>().Atual!.Itens);
        Assert.Null(item.Lote);
        await pdv.EntrarCodigoAsync("0431");
        Assert.Null(venda.AlertaLote);
        pdv.Tecla(Key.V, RawInputModifiers.Alt);
        await pdv.EsperarAsync(() => venda.Mensagem?.Contains(VendaViewModel.MensagemAcaoIndisponivel, StringComparison.Ordinal) == true, "bipe");
        Assert.Null(venda.Dialogo);
    }
}
