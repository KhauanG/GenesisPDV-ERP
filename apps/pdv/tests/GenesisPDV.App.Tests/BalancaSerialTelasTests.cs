using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Balanca;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// A balança serial no caixa (PDV 6.5, 10.7; 10.10, os critérios da balança serial; Fase 3, F3-B22, D129), com a
/// <see cref="BalancaSimulada"/> no lugar da serial (a <see cref="FabricaBalanca"/> trocada): o pesável com a balança
/// configurada entra pelo peso estável, sem permissão, com <c>origem_entrada = 'balanca'</c>; o instável, o abaixo do
/// mínimo e o negativo ficam no diálogo (Enter lê de novo, Esc não inclui); a falha de comunicação cai no peso digitado do
/// F3-B21 com a mesma permissão; o <c>0,750*código</c> continua peso digitado; sem o recurso da onda, nada é lido; a
/// inclusão recusada depois do peso lido deixa o diálogo aberto; a trava do <c>pesoDaBalanca</c> no
/// <see cref="ServicoVenda"/>; e a Central (aba 3) com o modelo, o "Ler peso" (F4) e a gravação auditada. Massa inventada
/// da 10.10.
/// </summary>
public class BalancaSerialTelasTests
{
    private static readonly Guid Queijo = Guid.Parse("019a0001-0000-7000-8000-000000000450");
    private static readonly Guid QueijoLote = Guid.Parse("019a0001-0000-7000-8000-000000000451");
    private static readonly Guid Kg = Guid.Parse("019a0006-0000-7000-8000-000000000002");
    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static Task<AmbienteUi> IniciarAsync(BalancaSimulada balanca) =>
        AmbienteUi.IniciarAsync(ajustar: s => s.AddSingleton<FabricaBalanca>(_ => balanca));

    private static readonly ConfiguracaoBalancaSerial Toledo = new()
    {
        Modelo = ModeloBalanca.Toledo,
        Protocolo = ProtocoloBalanca.ToledoP03,
        Porta = "COM9",
        TimeoutMs = 300,
    };

    /// <summary>O "QUEIJO COALHO KG" (KG, pesável, R$ 39,90) e a balança Toledo gravada na configuração local.</summary>
    private static async Task PrepararAsync(AmbienteUi pdv, bool comBalanca = true)
    {
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
        [
            new ProdutoRegistro
            {
                Id = Queijo, Codigo = 450, CodigoInterno = "0450", Nome = "QUEIJO COALHO KG", UnidadeId = Kg, PermiteFracao = true, PrecoVenda = 39.90m,
                BalancaTipo = "peso", BalancaPlu = 123, CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
            },
        ], Ct);
        var hardware = pdv.Servicos.GetRequiredService<ServicoHardware>();
        // D129: sem a configuração, a balança fica desligada.
        Assert.False(hardware.Balanca.Configurada);
        if (comBalanca)
        {
            await hardware.GravarAsync(hardware.Atual, hardware.Preferencias, null, null, Ct, balanca: Toledo);
        }
    }

    private static async Task<List<LogAuditoriaLocal>> AuditoriaAsync(AmbienteUi pdv, string acao)
    {
        await using var db = Banco(pdv);
        return await db.LogAuditoriaLocal.AsNoTracking().Where(l => l.Acao == acao).ToListAsync(Ct);
    }

    private static async Task<DialogoBalancaViewModel> BiparAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        venda.Mensagem = null;
        await pdv.EntrarCodigoAsync("0450");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoBalancaViewModel, "diálogo da balança");
        return (DialogoBalancaViewModel)venda.Dialogo!;
    }

    [AvaloniaFact]
    public async Task Peso_estavel_da_balanca_entra_sem_permissao_e_as_recusas_ficam_no_dialogo()
    {
        var balanca = new BalancaSimulada { PesoKg = 0.795m };
        using var pdv = await IniciarAsync(balanca);
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        // A MARIA (Operador de caixa) não digita peso sem o supervisor; o da balança não pede ninguém.
        Assert.False(servico.DigitaPeso);

        await pdv.EntrarCodigoAsync("0450");
        await pdv.EsperarAsync(() => servico.Atual?.Itens.Count == 1, "item pesado na balança");
        var item = servico.Atual!.Itens[0];
        Assert.Equal((0.795m, 31.72m, false, OrigemEntradaItem.Balanca), (item.Quantidade, item.ValorBruto, item.PesoDigitado, item.OrigemEntrada));
        Assert.Null(venda.Dialogo);
        Assert.Contains("(balança)", venda.Mensagem, StringComparison.Ordinal);
        // Duas leituras iguais seguidas; nenhuma liberação nem auditoria de peso digitado.
        Assert.Equal(2, balanca.Pedidos);
        Assert.Empty(servico.Atual.Liberacoes);
        Assert.Empty(await AuditoriaAsync(pdv, "peso_digitado"));

        // Instável até o tempo de espera: a mensagem, o diálogo aberto; o Enter lê de novo e o peso parado entra.
        balanca.Instavel = true;
        var dialogo = await BiparAsync(pdv, venda);
        await pdv.EsperarAsync(() => dialogo.Erro == PesagemBalanca.MensagemInstavel, "peso instável");
        Assert.Same(dialogo, venda.Dialogo);
        Assert.Single(servico.Atual!.Itens);
        balanca.Instavel = false;
        balanca.PesoKg = 1.250m;
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => servico.Atual!.Itens.Count == 2, "o Enter lê de novo");
        Assert.Equal((1.250m, OrigemEntradaItem.Balanca), (servico.Atual!.Itens[1].Quantidade, servico.Atual.Itens[1].OrigemEntrada));

        // Bipado antes de pôr o produto: o prato vazio não encerra a pesagem, e o produto posto dentro do tempo de espera
        // entra sozinho, sem Enter.
        balanca.Leituras.Enqueue(new LeituraPeso(0m, true));
        balanca.Leituras.Enqueue(new LeituraPeso(0m, true));
        balanca.PesoKg = 0.500m;
        var pedidos = balanca.Pedidos;
        await pdv.EntrarCodigoAsync("0450");
        await pdv.EsperarAsync(() => servico.Atual!.Itens.Count == 3, "o produto posto depois do bipe");
        Assert.Equal((0.500m, 4), (servico.Atual!.Itens[2].Quantidade, balanca.Pedidos - pedidos));
        Assert.Null(venda.Dialogo);

        // O peso igual ou abaixo do mínimo (0,010) até o tempo de espera e o negativo: a mensagem; Esc não inclui nada.
        balanca.PesoKg = 0.010m;
        dialogo = await BiparAsync(pdv, venda);
        await pdv.EsperarAsync(() => dialogo.Erro == PesagemBalanca.MensagemAbaixoDoMinimo(0.010m), "abaixo do mínimo");
        balanca.PesoKg = -0.120m;
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => dialogo.Erro == PesagemBalanca.MensagemNegativo, "negativo");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "Esc na balança");
        Assert.Equal(3, servico.Atual!.Itens.Count);

        // A quantidade digitada (0,750*código) continua peso digitado, também com a balança: nada é lido.
        pedidos = balanca.Pedidos;
        await pdv.EntrarCodigoAsync("0,750*0450");
        await pdv.EsperarFocoAsync("CampoSupervisor");
        Assert.Equal(PermissoesPdv.PesoManual, Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo).Pedido.Permissao);
        Assert.Equal(pedidos, balanca.Pedidos);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "Esc na liberação");

        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");
        await using var banco = Banco(pdv);
        var payload = JsonNode.Parse((await banco.EventosSaida.SingleAsync(e => e.Tipo == "venda.finalizada", Ct)).Payload)!;
        Assert.Equal(["balanca", "balanca", "balanca"], payload["itens_venda"]!.AsArray().Select(i => i!["origem_entrada"]!.GetValue<string>()));
        Assert.Equal([false, false, false], payload["itens_venda"]!.AsArray().Select(i => i!["peso_digitado"]!.GetValue<bool>()));
        Assert.Empty(payload["liberacoes"]!.AsArray());
    }

    /// <summary>
    /// Decisão 109 do README do PDV: a inclusão recusada depois do peso lido (aqui, o peso acima de 9.999,999 kg, que o
    /// protocolo genérico de 7 dígitos consegue mandar) deixa o diálogo aberto com o erro, e o Enter pesa de novo.
    /// </summary>
    [AvaloniaFact]
    public async Task Inclusao_recusada_depois_do_peso_lido_deixa_o_dialogo_aberto_e_o_Enter_pesa_de_novo()
    {
        var balanca = new BalancaSimulada { PesoKg = 10000m };
        using var pdv = await IniciarAsync(balanca);
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        var dialogo = await BiparAsync(pdv, venda);
        await pdv.EsperarAsync(() => dialogo.Erro is not null && !dialogo.Lendo, "inclusão recusada");
        Assert.Equal("Peso de no máximo 9.999,999 kg.", dialogo.Erro);
        Assert.Same(dialogo, venda.Dialogo);
        Assert.Empty(servico.Atual?.Itens ?? []);

        // Corrigido o peso no prato, o Enter faz uma nova pesagem (duas leituras) e inclui.
        balanca.PesoKg = 0.795m;
        var pedidos = balanca.Pedidos;
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => servico.Atual?.Itens.Count == 1, "o Enter pesa de novo");
        Assert.Equal((0.795m, OrigemEntradaItem.Balanca, 2), (servico.Atual!.Itens[0].Quantidade, servico.Atual.Itens[0].OrigemEntrada, balanca.Pedidos - pedidos));
        Assert.Null(venda.Dialogo);
    }

    /// <summary>
    /// A trava do <c>pesoDaBalanca</c> no serviço (sem confiar só no diálogo): o peso "da balança" só no pesável com o recurso
    /// da onda, com a origem <c>balanca</c>, sem a autorização do peso digitado e na faixa do peso; senão, um peso qualquer
    /// entraria com <c>peso_digitado = false</c>, sem <c>pdv.venda.peso_manual</c> e sem a auditoria.
    /// </summary>
    [AvaloniaFact]
    public async Task Servico_so_aceita_o_peso_da_balanca_no_pesavel_com_o_recurso()
    {
        var balanca = new BalancaSimulada();
        using var pdv = await IniciarAsync(balanca);
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var queijo = Assert.Single(await pdv.Servicos.GetRequiredService<ICatalogoProdutos>().ResolverAsync("0450", Ct));
        const string SoNoPesavel = "Peso da balança: só no produto pesado no caixa.";

        // O caminho do diálogo: entra sem a permissão (a MARIA não tem pdv.venda.peso_manual), sem liberação nem auditoria.
        Assert.False(servico.DigitaPeso);
        var incluido = await servico.IncluirResolvidoAsync(queijo, 0.795m, "0450", OrigemEntradaItem.Balanca, Ct, pesoDaBalanca: true);
        Assert.Equal(TipoResultadoEntrada.ItemIncluido, incluido.Tipo);
        var item = Assert.Single(servico.Atual!.Itens);
        Assert.Equal((0.795m, false, OrigemEntradaItem.Balanca), (item.Quantidade, item.PesoDigitado, item.OrigemEntrada));
        Assert.Empty(servico.Atual.Liberacoes);
        Assert.Empty(await AuditoriaAsync(pdv, "peso_digitado"));
        // Sem a marca, o mesmo pedido pede o peso (não inclui).
        Assert.Equal(TipoResultadoEntrada.InformarPeso, (await servico.IncluirResolvidoAsync(queijo, 0.795m, "0450", OrigemEntradaItem.Balanca, Ct)).Tipo);

        // O produto não pesável, junto da autorização do peso digitado, com outra origem e fora da faixa do peso.
        var agua = new ProdutoResolvido(new ProdutoVenda(Guid.Parse("019a0001-0000-7000-8000-000000000452"), 452, "0452", "ÁGUA 500ML", "UN", 2.50m));
        var recusas = new (Func<Task<ResultadoEntrada>> Pedido, string Mensagem)[]
        {
            (() => servico.IncluirResolvidoAsync(agua, 1m, "0452", OrigemEntradaItem.Balanca, Ct, pesoDaBalanca: true), SoNoPesavel),
            (() => servico.IncluirResolvidoAsync(queijo, 0.795m, "0450", OrigemEntradaItem.Balanca, Ct, peso: new AutorizacaoPeso(), pesoDaBalanca: true), SoNoPesavel),
            (() => servico.IncluirResolvidoAsync(queijo, 0.795m, "0450", OrigemEntradaItem.Teclado, Ct, pesoDaBalanca: true), SoNoPesavel),
            (() => servico.IncluirResolvidoAsync(queijo, 0.795m, "0450", null, Ct, pesoDaBalanca: true), SoNoPesavel),
            (() => servico.IncluirResolvidoAsync(queijo, 0m, "0450", OrigemEntradaItem.Balanca, Ct, pesoDaBalanca: true), "Informe o peso em kg, maior que zero (por exemplo 0,750)."),
            (() => servico.IncluirResolvidoAsync(queijo, 0.0005m, "0450", OrigemEntradaItem.Balanca, Ct, pesoDaBalanca: true), "Peso com no máximo 3 casas decimais."),
            (() => servico.IncluirResolvidoAsync(queijo, 10000m, "0450", OrigemEntradaItem.Balanca, Ct, pesoDaBalanca: true), "Peso de no máximo 9.999,999 kg."),
        };
        foreach (var (pedido, mensagem) in recusas)
        {
            Assert.Equal(mensagem, (await Assert.ThrowsAsync<RegraNegocioException>(pedido)).Message);
        }

        // Sem o recurso da onda (a nuvem de produção sem a R3), nem o pesável aceita o peso da balança.
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        var semRecurso = await Assert.ThrowsAsync<RegraNegocioException>(() =>
            servico.IncluirResolvidoAsync(queijo, 0.795m, "0450", OrigemEntradaItem.Balanca, Ct, pesoDaBalanca: true));
        Assert.Equal(SoNoPesavel, semRecurso.Message);
        Assert.Single(servico.Atual!.Itens);
        Assert.Empty(servico.Atual.Liberacoes);
        Assert.Null(venda.Dialogo);
        Assert.Equal(0, balanca.Pedidos);
    }

    /// <summary>D128 (1): o peso, agora o da balança, vem antes da lista dos lotes e chega ao item com a origem dela.</summary>
    [AvaloniaFact]
    public async Task O_peso_da_balanca_passa_pela_lista_dos_lotes()
    {
        var balanca = new BalancaSimulada { PesoKg = 0.400m };
        using var pdv = await IniciarAsync(balanca);
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
        [
            new ProdutoRegistro
            {
                Id = QueijoLote, Codigo = 451, CodigoInterno = "0451", Nome = "QUEIJO MINAS LOTE KG", UnidadeId = Kg, PermiteFracao = true,
                PrecoVenda = 30.00m, BalancaTipo = "peso", SolicitaLotePdv = true, CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
            },
        ], Ct);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        await pdv.EntrarCodigoAsync("0451");
        await pdv.EsperarFocoAsync("CampoLote");
        Assert.Equal(2, balanca.Pedidos);
        var lote = Assert.IsType<DialogoLoteViewModel>(venda.Dialogo);
        lote.Texto = "X99";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && servico.Atual?.Itens.Count == 1, "pesado com o lote");
        var item = servico.Atual!.Itens[0];
        Assert.Equal((0.400m, 12.00m, false, OrigemEntradaItem.Balanca, "X99"),
            (item.Quantidade, item.ValorBruto, item.PesoDigitado, item.OrigemEntrada, item.Lote?.Codigo));
        Assert.Empty(await AuditoriaAsync(pdv, "peso_digitado"));
    }

    /// <summary>
    /// A porta serial é de um só: cada pesagem abre a dela e só a solta no Dispose. A primeira leitura da primeira pesagem
    /// fica presa até o teste soltar (a balança que demora a responder).
    /// </summary>
    private sealed class PortaExclusiva
    {
        public TaskCompletionSource Soltar { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public bool Ocupada { get; set; }

        public int Pesagens { get; set; }
    }

    private sealed class BalancaDaPortaExclusiva(PortaExclusiva porta, bool presa) : IBalanca, IDisposable
    {
        private bool _aberta;

        public async Task<LeituraPeso> LerPesoAsync(CancellationToken ct = default)
        {
            if (!_aberta)
            {
                if (porta.Ocupada)
                {
                    throw new FalhaBalancaException("Porta COM9 ocupada.");
                }

                porta.Ocupada = _aberta = true;
            }

            if (presa)
            {
                presa = false;
                await porta.Soltar.Task;
            }

            return new LeituraPeso(0.600m, true);
        }

        public void Dispose()
        {
            if (_aberta)
            {
                porta.Ocupada = _aberta = false;
            }
        }
    }

    [AvaloniaFact]
    public async Task Esc_no_meio_da_leitura_e_o_bipe_seguinte_esperam_a_porta()
    {
        var porta = new PortaExclusiva();
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: s => s.AddSingleton<FabricaBalanca>(_ => new BalancaDaPortaExclusiva(porta, presa: porta.Pesagens++ == 0)));
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        // A primeira pesagem fica presa na leitura; o Esc fecha o diálogo sem esperar a balança.
        var primeiro = await BiparAsync(pdv, venda);
        await pdv.EsperarAsync(() => primeiro.Lendo, "lendo");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "Esc durante a leitura");

        // O bipe seguinte espera a porta (não vira "sem comunicação"); solta a primeira, a segunda pesa e inclui.
        var segundo = await BiparAsync(pdv, venda);
        Assert.True(segundo.Lendo);
        porta.Soltar.SetResult();
        await pdv.EsperarAsync(() => servico.Atual?.Itens.Count == 1, "pesado depois da porta livre");
        Assert.Equal((0.600m, OrigemEntradaItem.Balanca), (servico.Atual!.Itens[0].Quantidade, servico.Atual.Itens[0].OrigemEntrada));
        Assert.False(porta.Ocupada);
    }

    [AvaloniaFact]
    public async Task Falha_de_comunicacao_cai_no_peso_digitado_com_a_mesma_permissao()
    {
        var balanca = new BalancaSimulada { SemComunicacao = true };
        using var pdv = await IniciarAsync(balanca);
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        await pdv.EntrarCodigoAsync("0450");
        await pdv.EsperarFocoAsync("CampoPeso");
        var peso = Assert.IsType<DialogoPesoViewModel>(venda.Dialogo);
        Assert.StartsWith("Balança sem comunicação.", peso.Aviso, StringComparison.Ordinal);
        peso.Peso = "0,750";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.PesoManual, liberacao.Pedido.Permissao);
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Balança sem comunicação";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "peso liberado");
        var item = Assert.Single(servico.Atual!.Itens);
        Assert.Equal((0.750m, true, OrigemEntradaItem.Teclado), (item.Quantidade, item.PesoDigitado, item.OrigemEntrada));
        Assert.Equal((Guid?)Carlos, Assert.Single(await AuditoriaAsync(pdv, "peso_digitado")).AutorizadoPorId);
        Assert.Equal(AcaoLiberacao.PesoManual, Assert.Single(servico.Atual.Liberacoes).Acao);
    }

    [AvaloniaFact]
    public async Task Sem_o_recurso_da_onda_a_balanca_nao_e_lida()
    {
        var balanca = new BalancaSimulada();
        using var pdv = await IniciarAsync(balanca);
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await pdv.EntrarCodigoAsync("0450");
        await pdv.EsperarAsync(() => servico.Atual?.Itens.Count == 1, "pesável como o 0.13.0");
        Assert.Equal((1m, false, 0), (servico.Atual!.Itens[0].Quantidade, servico.Atual.Itens[0].PesoDigitado, balanca.Pedidos));
        Assert.Null(venda.Dialogo);
    }

    [AvaloniaFact]
    public async Task Central_le_o_peso_com_a_tela_e_grava_a_balanca_com_auditoria()
    {
        var balanca = new BalancaSimulada { PesoKg = 0.795m };
        using var pdv = await IniciarAsync(balanca);
        await pdv.AtivarDemonstracaoELogarAsync();
        pdv.Shell.IrParaLogin();
        await pdv.EsperarFocoAsync("CampoUsuario");
        await pdv.EntrarNaCentralPeloLoginAsync("2", "4321");
        var tela = await pdv.AbrirAbaHardwareAsync();

        // Sem balança (D129): o F4 pede o modelo e nada é lido.
        Assert.Equal((0, false), (tela.BalancaModeloIndice, tela.BalancaLigada));
        pdv.Tecla(Key.F4);
        await pdv.EsperarAsync(() => tela.Erro is not null, "sem modelo");
        Assert.StartsWith("Escolha o modelo da balança", tela.Erro, StringComparison.Ordinal);
        Assert.Equal(0, balanca.Pedidos);

        // O modelo põe o protocolo dele (a Filizola, o dela; a Toledo, o P03); a porta é obrigatória.
        tela.BalancaModeloIndice = (int)ModeloBalanca.Filizola;
        Assert.Equal((int)ProtocoloBalanca.Filizola, tela.BalancaProtocoloIndice);
        tela.BalancaModeloIndice = (int)ModeloBalanca.Toledo;
        Assert.Equal(((int)ProtocoloBalanca.ToledoP03, true, "9600", "0,010"), (tela.BalancaProtocoloIndice, tela.BalancaLigada, tela.BalancaBaud, tela.BalancaPesoMinimo));
        pdv.Tecla(Key.F4);
        await pdv.EsperarAsync(() => tela.Erro?.StartsWith("Informe a porta serial da balança", StringComparison.Ordinal) == true, "sem porta");
        tela.BalancaPorta = "COM9";
        pdv.Tecla(Key.F4);
        await pdv.EsperarAsync(() => tela.Mensagem is not null, "peso lido");
        Assert.Equal("Peso lido: 0,795 kg (estável), pelo protocolo Toledo P03.", tela.Mensagem);
        balanca.SemComunicacao = true;
        pdv.Tecla(Key.F4);
        await pdv.EsperarAsync(() => tela.Erro is not null, "sem comunicação");
        Assert.Equal("Sem comunicação com a balança: Balança sem comunicação.", tela.Erro);

        // F2 grava as chaves e a auditoria (antes: nenhuma; depois: a Toledo na COM9).
        tela.BalancaTimeoutMs = "1500";
        pdv.Tecla(Key.F2);
        await pdv.EsperarAsync(() => tela.Mensagem?.StartsWith(ViewModels.Central.AbaHardwareViewModel.MensagemSalva, StringComparison.Ordinal) == true, "salva");
        var gravada = pdv.Servicos.GetRequiredService<ServicoHardware>().Balanca;
        Assert.Equal((ModeloBalanca.Toledo, ProtocoloBalanca.ToledoP03, "COM9", 1500), (gravada.Modelo, gravada.Protocolo, gravada.Porta, gravada.TimeoutMs));
        Assert.True(pdv.Servicos.GetRequiredService<BalancaDoTerminal>().Configurada);
        await using var db = Banco(pdv);
        var chaves = await db.ConfiguracaoTerminal.Where(c => c.Chave.StartsWith("balanca.")).ToDictionaryAsync(c => c.Chave, c => c.Valor, Ct);
        Assert.Equal(("\"toledo\"", "\"toledo_p03\"", "\"COM9\"", "1500"),
            (chaves[ChavesBalanca.Modelo], chaves[ChavesBalanca.Protocolo], chaves[ChavesBalanca.Porta], chaves[ChavesBalanca.TimeoutMs]));
        var auditoria = await db.LogAuditoriaLocal.SingleAsync(a => a.Entidade == "configuracao_terminal", Ct);
        Assert.Contains("\"balanca.modelo\":\"nenhuma\"", auditoria.Antes, StringComparison.Ordinal);
        Assert.Contains("\"balanca.modelo\":\"toledo\"", auditoria.Depois, StringComparison.Ordinal);
        Assert.Contains("balança Toledo P03 em COM9", auditoria.Descricao, StringComparison.Ordinal);
    }
}
