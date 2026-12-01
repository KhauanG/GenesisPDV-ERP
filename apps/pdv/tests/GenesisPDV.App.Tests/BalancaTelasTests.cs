using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// Etiqueta de balança e peso digitado no caixa (PDV 10.6, 10.7; 10.10, os critérios da etiqueta e do peso; Fase 3,
/// F3-B21), só pelo teclado: a etiqueta por valor e por peso no layout em vigor na loja, a ilegível, a com multiplicador,
/// o PLU sem produto, o código exato que tem prioridade, o layout código 6 + valor 6 que não lê etiqueta, o produto UN com
/// o alerta de cadastro, a linha que não muda de quantidade; o peso digitado da MARIA (sem <c>pdv.venda.peso_manual</c>:
/// o CARLOS libera) e com a permissão (sem PIN), pelo diálogo "Peso (kg)", pelo <c>0,750*código</c> e pelo <c>F3</c> que
/// aumenta; a etiqueta e o peso digitado pela lista dos lotes; o alerta de novo na sessão de caixa nova; sem o recurso da
/// onda, nada disso (vende como o 0.13.0). Massa inventada da 10.10.
/// </summary>
public class BalancaTelasTests
{
    private static readonly Guid Queijo = Guid.Parse("019a0001-0000-7000-8000-000000000440");
    private static readonly Guid ProdutoUn = Guid.Parse("019a0001-0000-7000-8000-000000000441");
    private static readonly Guid Interno = Guid.Parse("019a0001-0000-7000-8000-000000000442");
    private static readonly Guid QueijoLote = Guid.Parse("019a0001-0000-7000-8000-000000000443");
    private static readonly Guid SemPrecoLote = Guid.Parse("019a0001-0000-7000-8000-000000000444");
    private static readonly Guid Plu1230 = Guid.Parse("019a0001-0000-7000-8000-000000000445");
    private static readonly Guid LoteQm = Guid.Parse("019a0008-0000-7000-8000-000000000443");
    private static readonly Guid Estoque = Guid.Parse("019a0007-0000-7000-8000-000000000443");
    private static readonly Guid Vendavel = Guid.Parse("019a0007-0000-7000-8000-000000000444");
    private static readonly Guid Un = Guid.Parse("019a0006-0000-7000-8000-000000000001");
    private static readonly Guid Kg = Guid.Parse("019a0006-0000-7000-8000-000000000002");
    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static ConfiguracaoRegistro Configuracao(string chave, string valor, Guid? loja = null) => new()
    {
        Id = Guid.CreateVersion7(),
        Escopo = loja is null ? "empresa" : "loja",
        LojaId = loja,
        Chave = chave,
        Valor = valor,
    };

    /// <summary>
    /// O "QUEIJO COALHO KG" (PLU 123, KG, pesável, R$ 39,90), o "PRODUTO UN DA BALANÇA" (PLU 456, UN, R$ 10,00) e as
    /// configurações pedidas (o layout da etiqueta).
    /// </summary>
    private static async Task CadastrarAsync(AmbienteUi pdv, params ConfiguracaoRegistro[] configuracoes)
    {
        var agora = DateTimeOffset.UtcNow;
        var linhas = new List<LinhaEspelho>
        {
            new ProdutoRegistro
            {
                Id = Queijo, Codigo = 440, CodigoInterno = "0440", Nome = "QUEIJO COALHO KG", UnidadeId = Kg, PermiteFracao = true, PrecoVenda = 39.90m,
                BalancaTipo = "peso", BalancaPlu = 123,
            },
            new ProdutoRegistro
            {
                Id = ProdutoUn, Codigo = 441, CodigoInterno = "0441", Nome = "PRODUTO UN DA BALANCA", UnidadeId = Un, PrecoVenda = 10.00m,
                BalancaTipo = "peso", BalancaPlu = 456,
            },
        };
        linhas.AddRange(configuracoes);
        foreach (var linha in linhas)
        {
            linha.CriadoEm = linha.AtualizadoEm = agora;
            linha.Versao = 1;
        }

        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(linhas, Ct);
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

    private static async Task<JsonNode> FinalizarAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");
        await using var banco = Banco(pdv);
        return JsonNode.Parse((await banco.EventosSaida.SingleAsync(e => e.Tipo == "venda.finalizada", Ct)).Payload)!;
    }

    private static async Task ErroAsync(AmbienteUi pdv, VendaViewModel venda, string codigo, string mensagem)
    {
        await pdv.EntrarCodigoAsync(codigo);
        await pdv.EsperarAsync(() => venda.Mensagem?.StartsWith(mensagem, StringComparison.Ordinal) == true, mensagem);
        Assert.True(venda.MensagemEhErro);
    }

    [AvaloniaFact]
    public async Task Etiqueta_por_valor_vende_o_valor_impresso_e_as_recusas_nao_incluem_nada()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var atalhos = pdv.Servicos.GetRequiredService<ServicoAtalhos>();

        // DV inválido (o certo é 9): ilegível, com o bipe de erro, e nada incluído.
        var bipes = atalhos.Bipes;
        await ErroAsync(pdv, venda, "2001230015905", LeitorEtiqueta.MensagemIlegivel);
        Assert.Equal(bipes + 1, atalhos.Bipes);
        // PLU sem produto.
        await ErroAsync(pdv, venda, "2007890002501", "Produto não encontrado: 2007890002501");
        // Etiqueta zerada.
        await ErroAsync(pdv, venda, "2001230000004", "Etiqueta de balança sem valor");
        // O multiplicador (no código e o pendente) é recusado.
        await ErroAsync(pdv, venda, "3*2001230015909", LeitorEtiqueta.MensagemComMultiplicador);
        await pdv.EntrarCodigoAsync("3*");
        await pdv.EsperarAsync(() => venda.MultiplicadorPendente == 3m, "multiplicador pendente");
        // A mensagem da recusa anterior sai antes do bipe, para a espera ver a resposta deste.
        venda.Mensagem = null;
        await ErroAsync(pdv, venda, "2001230015909", LeitorEtiqueta.MensagemComMultiplicador);
        Assert.Null(servico.Atual);
        // D128 (3): o multiplicador continua pendente depois da recusa, como nas outras.
        Assert.Equal(3m, venda.MultiplicadorPendente);
        venda.MultiplicadorPendente = null;

        await pdv.EntrarCodigoAsync("2001230015909");
        await pdv.EsperarAsync(() => servico.Atual?.Itens.Count == 1, "etiqueta incluída");
        var item = servico.Atual!.Itens[0];
        Assert.Equal(
            (0.398m, 39.90m, 15.90m, OrigemPreco.Balanca, OrigemEntradaItem.Etiqueta, "2001230015909", false),
            (item.Quantidade, item.PrecoUnitario, item.ValorBruto, item.OrigemPreco, item.OrigemEntrada, item.CodigoLido, item.PesoDigitado));
        Assert.Equal("15,90", venda.TotalTexto);

        // A linha da etiqueta não muda a quantidade: "+" e o F3 são recusados.
        await ErroAsync(pdv, venda, "+", Venda.MensagemQuantidadeEtiqueta);
        Assert.Equal(0.398m, item.Quantidade);

        var payload = await FinalizarAsync(pdv, venda);
        var linha = Assert.Single(payload["itens_venda"]!.AsArray())!;
        Assert.Equal(
            ("etiqueta", "balanca", false, "0.398", "15.90", "39.9000"),
            (linha["origem_entrada"]!.GetValue<string>(), linha["origem_preco"]!.GetValue<string>(), linha["peso_digitado"]!.GetValue<bool>(),
                linha["quantidade"]!.GetValue<string>(), linha["valor_bruto"]!.GetValue<string>(), linha["preco_unitario"]!.GetValue<string>()));
    }

    [AvaloniaFact]
    public async Task Etiqueta_por_peso_da_loja_e_o_produto_UN_com_o_alerta_de_cadastro()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        // A empresa no Valor e a loja (o "Personalizar") no Peso: vale a da loja.
        await CadastrarAsync(pdv,
            Configuracao(ChavesConfiguracao.TipoBalanca, "\"valor\""),
            Configuracao(ChavesConfiguracao.TipoBalanca, "\"peso\"", CatalogoDemonstracao.LojaDemonstracao));
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        await pdv.EntrarCodigoAsync("2001230015909");
        await pdv.EsperarAsync(() => servico.Atual?.Itens.Count == 1, "etiqueta por peso");
        var queijo = servico.Atual!.Itens[0];
        Assert.Equal((1.590m, 39.90m, 63.44m, OrigemPreco.Varejo), (queijo.Quantidade, queijo.PrecoUnitario, queijo.ValorBruto, queijo.OrigemPreco));

        // O produto UN pela etiqueta: 12,345 KG no item e o alerta de cadastro uma vez por produto.
        await pdv.EntrarCodigoAsync("2004560123450");
        await pdv.EsperarAsync(() => servico.Atual!.Itens.Count == 2, "produto UN");
        await pdv.EntrarCodigoAsync("2004560123450");
        await pdv.EsperarAsync(() => servico.Atual!.Itens.Count == 3, "produto UN de novo, sem agrupar");
        var un = servico.Atual!.Itens[1];
        Assert.Equal((12.345m, "KG", 123.45m), (un.Quantidade, un.Unidade, un.ValorBruto));
        await using var banco = Banco(pdv);
        var alerta = Assert.Single(await banco.EventosSaida.AsNoTracking().Where(e => e.Tipo == "alerta.cadastro").ToListAsync(Ct));
        var corpo = JsonNode.Parse(alerta.Payload)!;
        Assert.Equal(("unidade_nao_fracionavel_balanca", ProdutoUn.ToString(), "produto", ProdutoUn),
            (corpo["tipo_alerta"]!.GetValue<string>(), corpo["produto_id"]!.GetValue<string>(), alerta.AgregadoTipo, alerta.AgregadoId));
        Assert.Equal("2004560123450", corpo["detalhes"]!["codigo_lido"]!.GetValue<string>());

        // O caixa fechado e reaberto sem reiniciar o programa (D128, 4): a sessão nova avisa de novo (o gerente pode ter
        // fechado o alerta no ERP sem corrigir o cadastro).
        await FinalizarAsync(pdv, venda);
        var caixa = pdv.Servicos.GetRequiredService<ServicoCaixa>();
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var anterior = sessao.SessaoCaixaId!.Value;
        var supervisor = new Operador(Carlos, 2, "carlos", "CARLOS", 100m, Master: true);
        var preparado = await caixa.PrepararFechamentoAsync(new LiberacaoConcedida(supervisor, "Fim do expediente", DateTimeOffset.UtcNow), Ct);
        preparado.Fechamento.Contar(new Dictionary<Guid, decimal>());
        await caixa.FecharAsync(preparado, preparado.Fechamento.Confirmar(zeraCaixa: true, "Fechamento do teste"),
            new LiberacaoConcedida(supervisor, "Fim do expediente", DateTimeOffset.UtcNow), sair: false, Ct);
        await caixa.AbrirAsync(0m, null, null, null, new LiberacaoConcedida(supervisor, "Dia seguinte", DateTimeOffset.UtcNow), ct: Ct);
        var nova = sessao.SessaoCaixaId!.Value;
        Assert.NotEqual(anterior, nova);
        await pdv.EntrarCodigoAsync("2004560123450");
        await pdv.EsperarAsync(() => servico.Atual is { Aberta: true, Itens.Count: 1 }, "produto UN na sessão nova");
        await pdv.EntrarCodigoAsync("2004560123450");
        await pdv.EsperarAsync(() => servico.Atual!.Itens.Count == 2, "produto UN de novo na sessão nova");
        var alertas = await banco.EventosSaida.AsNoTracking().Where(e => e.Tipo == "alerta.cadastro").ToListAsync(Ct);
        Assert.Equal(2, alertas.Count);
    }

    [AvaloniaFact]
    public async Task O_codigo_exato_tem_prioridade_e_o_layout_que_nao_cabe_nao_le_etiqueta()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
        [
            new ProdutoRegistro
            {
                Id = Interno, Codigo = 442, CodigoInterno = "0442", Nome = "CODIGO INTERNO DO NUVEM3", UnidadeId = Un, PrecoVenda = 5.00m,
                CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
            },
            new ProdutoCodigoBarrasRegistro
            {
                Id = Guid.CreateVersion7(), ProdutoId = Interno, Codigo = "2001230015909", Principal = true, Fator = 1m, Tipo = "interno",
                UsaVenda = true, CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
            },
            // O PLU que o código de 6 dígitos leria no 2001230015701 ("001230"): o layout 6 + 6 não pode chegar a ele.
            new ProdutoRegistro
            {
                Id = Plu1230, Codigo = 445, CodigoInterno = "0445", Nome = "PRODUTO DO PLU 1230", UnidadeId = Kg, PermiteFracao = true, PrecoVenda = 10.00m,
                BalancaTipo = "peso", BalancaPlu = 1230, CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
            },
        ], Ct);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        await pdv.EntrarCodigoAsync("2001230015909");
        await pdv.EsperarAsync(() => servico.Atual?.Itens.Count == 1, "código exato");
        Assert.Equal((Interno, 1m, (string?)null), (servico.Atual!.Itens[0].ProdutoId, servico.Atual.Itens[0].Quantidade, servico.Atual.Itens[0].OrigemEntrada));

        // Código 6 (da empresa) + valor 6 (o padrão): não cabe em 13 dígitos, o caixa não lê etiqueta.
        var codigo6 = Configuracao(ChavesConfiguracao.BalancaTamanhoCodigo, "6");
        codigo6.CriadoEm = codigo6.AtualizadoEm = agora;
        codigo6.Versao = 1;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync([codigo6], Ct);
        await ErroAsync(pdv, venda, "2001230015701", "Produto não encontrado: 2001230015701");
        Assert.Single(servico.Atual!.Itens);
        Assert.DoesNotContain(servico.Atual.Itens, i => i.ProdutoId == Plu1230);
    }

    [AvaloniaFact]
    public async Task Peso_digitado_sem_a_permissao_pede_o_supervisor_e_com_ela_entra_direto()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        Assert.False(servico.DigitaPeso);

        // A MARIA bipa o queijo: "Peso (kg)"; Esc não inclui nada.
        await pdv.EntrarCodigoAsync("0440");
        await pdv.EsperarFocoAsync("CampoPeso");
        var peso = Assert.IsType<DialogoPesoViewModel>(venda.Dialogo);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "Esc no peso");
        Assert.Null(servico.Atual);

        // Peso inválido fica no diálogo; 0,750 pede o supervisor, com o produto e o peso.
        await pdv.EntrarCodigoAsync("0440");
        await pdv.EsperarFocoAsync("CampoPeso");
        peso = Assert.IsType<DialogoPesoViewModel>(venda.Dialogo);
        foreach (var invalido in new[] { "0", "-1", "0,7505", "10000" })
        {
            peso.Peso = invalido;
            pdv.Tecla(Key.Enter);
            await pdv.EsperarAsync(() => peso.Erro is not null, $"peso {invalido} recusado");
            Assert.Same(peso, venda.Dialogo);
        }

        peso.Peso = "0,750";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.PesoManual, liberacao.Pedido.Permissao);
        Assert.Contains("Peso digitado — QUEIJO COALHO KG 0,750 kg", liberacao.Pedido.Titulo, StringComparison.Ordinal);
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Balança da loja em manutenção";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "peso liberado");
        var item = Assert.Single(servico.Atual!.Itens);
        Assert.Equal((0.750m, 29.93m, true, OrigemEntradaItem.Teclado), (item.Quantidade, item.ValorBruto, item.PesoDigitado, item.OrigemEntrada));
        Assert.Contains("CARLOS", venda.Mensagem, StringComparison.OrdinalIgnoreCase);
        var auditoria = Assert.Single(await AuditoriaAsync(pdv, "peso_digitado"));
        Assert.Equal(("Balança da loja em manutenção", (Guid?)Carlos), (auditoria.Motivo, auditoria.AutorizadoPorId));
        var linha = Assert.Single(servico.Atual!.Liberacoes);
        Assert.Equal((AcaoLiberacao.PesoManual, (Guid?)item.Id), (linha.Acao, linha.ItemVendaId));

        // O F3 que aumenta a linha (0,750 → 1,000) também pede o supervisor; liberado, a auditoria e a linha de novo.
        venda.ItemSelecionado = venda.Itens[0];
        venda.QuantidadeCommand.Execute(null);
        var quantidade = Assert.IsType<DialogoQuantidadeViewModel>(venda.Dialogo);
        quantidade.Valor = "1,000";
        await quantidade.ConfirmarCommand.ExecuteAsync(null);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.PesoManual, liberacao.Pedido.Permissao);
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Completou a peça";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "aumento liberado");
        Assert.Equal((1.000m, 39.90m), (item.Quantidade, item.ValorBruto));
        Assert.Equal(2, servico.Atual!.Liberacoes.Count);
        Assert.Equal(2, (await AuditoriaAsync(pdv, "peso_digitado")).Count);

        // Com a permissão (o Encarregado), o 0,500*código entra direto, sem PIN e sem a linha em liberacoes.
        PerfilDaMaria(pdv, p => p.Append(PermissoesPdv.PesoManual));
        await pdv.EntrarCodigoAsync("0,500*0440");
        await pdv.EsperarAsync(() => servico.Atual!.Itens.Count == 2, "com a permissão");
        var direto = servico.Atual!.Itens[1];
        Assert.Equal((0.500m, true), (direto.Quantidade, direto.PesoDigitado));
        Assert.Equal(2, servico.Atual!.Liberacoes.Count);
        Assert.Null((await AuditoriaAsync(pdv, "peso_digitado")).OrderBy(a => a.OcorridoEm).Last().AutorizadoPorId);

        var payload = await FinalizarAsync(pdv, venda);
        Assert.Equal([true, true], payload["itens_venda"]!.AsArray().Select(i => i!["peso_digitado"]!.GetValue<bool>()));
        Assert.Equal(["teclado", "teclado"], payload["itens_venda"]!.AsArray().Select(i => i!["origem_entrada"]!.GetValue<string>()));
        Assert.Equal([AcaoLiberacao.PesoManual, AcaoLiberacao.PesoManual], payload["liberacoes"]!.AsArray().Select(l => l!["acao"]!.GetValue<string>()));
    }

    /// <summary>
    /// Com "Solicita Lote PDV" (D128, 1: o peso antes da lista dos lotes): a etiqueta e o peso digitado autorizado chegam ao
    /// item pela lista; as recusas da etiqueta que não dependem do lote (a zerada, o produto sem preço) vêm antes dela.
    /// </summary>
    [AvaloniaFact]
    public async Task A_etiqueta_e_o_peso_digitado_passam_pela_lista_dos_lotes()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
        [
            new ProdutoRegistro
            {
                Id = QueijoLote, Codigo = 443, CodigoInterno = "0443", Nome = "QUEIJO MINAS LOTE KG", UnidadeId = Kg, PermiteFracao = true,
                PrecoVenda = 30.00m, BalancaTipo = "peso", BalancaPlu = 789, SolicitaLotePdv = true, CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
            },
            new ProdutoRegistro
            {
                Id = SemPrecoLote, Codigo = 444, CodigoInterno = "0444", Nome = "QUEIJO SEM PRECO KG", UnidadeId = Kg, PermiteFracao = true,
                PrecoVenda = 0m, BalancaTipo = "peso", BalancaPlu = 790, SolicitaLotePdv = true, CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
            },
            new LojaRegistro
            {
                Id = CatalogoDemonstracao.LojaDemonstracao, Codigo = 1, Nome = "Loja demonstração", EstoqueId = Estoque,
                CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
            },
            new TipoEstoqueRegistro
            {
                Id = Vendavel, Nome = "Disponível", Vendavel = true, Padrao = true, Ativo = true, CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
            },
            new ProdutoLoteRegistro
            {
                Id = LoteQm, ProdutoId = QueijoLote, Lote = "QM-1", Validade = servico.Hoje.AddDays(10), Ativo = true,
                CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
            },
        ], Ct);
        await using (var db = Banco(pdv))
        {
            db.Set<SaldoLoteRegistro>().Add(new SaldoLoteRegistro
            {
                Id = Guid.CreateVersion7(),
                EstoqueId = Estoque,
                ProdutoId = QueijoLote,
                LoteId = LoteQm,
                TipoEstoqueId = Vendavel,
                Quantidade = 5m,
                Versao = 1,
                CriadoEm = agora,
                AtualizadoEm = agora,
            });
            await db.SaveChangesAsync(Ct);
        }

        // A etiqueta zerada e o produto sem preço são recusados sem abrir a lista (sem chamar o supervisor à toa).
        await ErroAsync(pdv, venda, "2007890000002", "Etiqueta de balança sem valor");
        Assert.Null(venda.Dialogo);
        await ErroAsync(pdv, venda, "2007900010007", "Produto sem preço");
        Assert.Null(venda.Dialogo);
        Assert.Null(servico.Atual);

        // A etiqueta de R$ 30,00: a lista dos lotes e o item com o valor impresso e o lote.
        await pdv.EntrarCodigoAsync("2007890030009");
        await pdv.EsperarFocoAsync("CampoLote");
        Assert.Equal(["QM-1"], Assert.IsType<DialogoLoteViewModel>(venda.Dialogo).Linhas.Select(l => l.Codigo));
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "etiqueta com o lote");
        var etiqueta = Assert.Single(servico.Atual!.Itens);
        Assert.Equal(
            (OrigemEntradaItem.Etiqueta, OrigemPreco.Balanca, 1.000m, 30.00m, "2007890030009", "QM-1", false),
            (etiqueta.OrigemEntrada, etiqueta.OrigemPreco, etiqueta.Quantidade, etiqueta.ValorBruto, etiqueta.CodigoLido, etiqueta.Lote?.Codigo,
                etiqueta.PesoDigitado));

        // O peso digitado da MARIA: o peso, o supervisor e só então a lista; o item leva a marca, a linha e a auditoria.
        await pdv.EntrarCodigoAsync("0443");
        await pdv.EsperarFocoAsync("CampoPeso");
        var peso = Assert.IsType<DialogoPesoViewModel>(venda.Dialogo);
        peso.Peso = "0,750";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.PesoManual, liberacao.Pedido.Permissao);
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Balança da loja em manutenção";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoLote");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && servico.Atual!.Itens.Count == 2, "peso digitado com o lote");
        var digitado = servico.Atual!.Itens[1];
        Assert.Equal((0.750m, 22.50m, true, "QM-1"), (digitado.Quantidade, digitado.ValorBruto, digitado.PesoDigitado, digitado.Lote?.Codigo));
        var linha = Assert.Single(servico.Atual.Liberacoes);
        Assert.Equal((AcaoLiberacao.PesoManual, (Guid?)digitado.Id), (linha.Acao, linha.ItemVendaId));
        var auditoria = Assert.Single(await AuditoriaAsync(pdv, "peso_digitado"));
        Assert.Equal(("Balança da loja em manutenção", (Guid?)Carlos), (auditoria.Motivo, auditoria.AutorizadoPorId));

        var payload = await FinalizarAsync(pdv, venda);
        Assert.Equal(
            [("etiqueta", false, "30.00", "QM-1"), ("teclado", true, "22.50", "QM-1")],
            payload["itens_venda"]!.AsArray().Select(i => (i!["origem_entrada"]!.GetValue<string>(), i["peso_digitado"]!.GetValue<bool>(),
                i["valor_bruto"]!.GetValue<string>(), i["lote"]!.GetValue<string>())));
        Assert.Equal([AcaoLiberacao.PesoManual], payload["liberacoes"]!.AsArray().Select(l => l!["acao"]!.GetValue<string>()));
    }

    [AvaloniaFact]
    public async Task O_KG_que_nao_usa_balanca_e_a_pesquisa_seguem_a_regra()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        // O QUEIJO COALHO KG da demonstração (balanca_tipo = 'nao_usa'): a quantidade é livre (10.1), sem a marca.
        await pdv.EntrarCodigoAsync("0,750*0050");
        await pdv.EsperarAsync(() => servico.Atual?.Itens.Count == 1, "KG livre");
        Assert.False(servico.Atual!.Itens[0].PesoDigitado);
        // O produto peso com UN (PRODUTO UN DA BALANÇA) vende por unidade, sem pedir peso.
        await pdv.EntrarCodigoAsync("0441");
        await pdv.EsperarAsync(() => servico.Atual!.Itens.Count == 2, "UN sem peso");
        Assert.Equal((1m, false), (servico.Atual!.Itens[1].Quantidade, servico.Atual.Itens[1].PesoDigitado));

        // O Enter da pesquisa F2 no queijo pesável abre o "Peso (kg)" (sem a quantidade digitada).
        await pdv.EntrarCodigoAsync("QUEIJO COALHO");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoPesquisaViewModel p && p.Resultados.Any(r => r.Produto.Id == Queijo), "pesquisa");
        var pesquisa = (DialogoPesquisaViewModel)venda.Dialogo!;
        pesquisa.Selecionado = pesquisa.Resultados.First(r => r.Produto.Id == Queijo);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoPeso");
        Assert.IsType<DialogoPesoViewModel>(venda.Dialogo);
    }

    [AvaloniaFact]
    public async Task Sem_o_recurso_da_onda_vende_como_o_0_13_0()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        // A etiqueta sem o código exato: "Produto não encontrado".
        await ErroAsync(pdv, venda, "2001230015909", "Produto não encontrado: 2001230015909");
        // O pesável entra com a quantidade do campo, sem diálogo nem a marca.
        await pdv.EntrarCodigoAsync("0440");
        await pdv.EsperarAsync(() => servico.Atual?.Itens.Count == 1, "pesável como antes");
        Assert.Equal((1m, false), (servico.Atual!.Itens[0].Quantidade, servico.Atual.Itens[0].PesoDigitado));
        Assert.Null(venda.Dialogo);
    }
}
