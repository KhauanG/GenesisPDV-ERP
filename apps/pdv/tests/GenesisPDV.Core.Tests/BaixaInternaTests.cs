using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.CatalogoTeste;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// A baixa interna no caixa (avaria, consumo na loja; PDV 16.14, 13.3, 21.2, 21.6; Fase 3, F3-B52; D102): a forma
/// <c>consumo_interno</c> só com a onda R4, pelo total e sozinha, sem troco, com o motivo em <c>vendas.observacao</c>, as
/// recusas com o motivo na tela, o cancelamento sem dinheiro, a troca recusada e o fechamento e o resumo sem ela. A
/// permissão, o recurso da nuvem, o vendedor e o limite de valor são do serviço (App.Tests).
/// </summary>
public class BaixaInternaTests
{
    private static readonly FormaPagamentoInfo Avarias = new(
        Guid.CreateVersion7(), "Avarias", "90", RegrasFormaPagamento.TipoBaixaInterna, PermiteTroco: false, BaixaInternaLiberada: true);

    private static readonly Liberacao DoSupervisor = new(Supervisor, 0m, " Lata amassada no estoque ", Agora);

    [Fact]
    public void Forma_so_aparece_com_a_onda_R4_e_nunca_da_troco()
    {
        Assert.Equal(FluxoPagamento.Indisponivel, (Avarias with { BaixaInternaLiberada = false }).Fluxo);
        Assert.Equal(FluxoPagamento.BaixaInterna, Avarias.Fluxo);
        // O vale liberado não libera a baixa (e vice-versa): cada uma pelo próprio parâmetro.
        Assert.Equal(FluxoPagamento.Indisponivel, (Avarias with { BaixaInternaLiberada = false, ValeLiberado = true }).Fluxo);
        Assert.False((Avarias with { PermiteTroco = true }).DaTroco);
        Assert.Equal(FluxoPagamento.Indisponivel, (Avarias with { Integracao = IntegracaoForma.Tef }).Fluxo);
    }

    [Fact]
    public void Lanca_pelo_total_com_o_motivo_aparado_e_a_liberacao_consumo_interno()
    {
        var venda = VendaComItens(5m, 7.50m);
        venda.IniciarPagamento();

        var p = venda.LancarBaixaInterna(Avarias, "  lata amassada  ", Agora, DoSupervisor);

        Assert.Equal((12.50m, 0m, RegrasFormaPagamento.TipoBaixaInterna), (p.Valor, p.Troco, p.TipoForma));
        Assert.Equal(Supervisor, p.Detalhe.AutorizadoPorId);
        Assert.Equal("lata amassada", venda.Observacao);
        Assert.True(venda.BaixaInterna);
        Assert.True(venda.Quitada);
        var linha = Assert.Single(venda.Liberacoes);
        Assert.Equal((AcaoLiberacao.ConsumoInterno, (Guid?)null, (decimal?)null, "Lata amassada no estoque"),
            (linha.Acao, linha.ItemVendaId, linha.ValorPct, linha.Motivo));
        venda.Finalizar(Agora, Guid.CreateVersion7());
        Assert.Equal(StatusVenda.Finalizada, venda.Status);
    }

    [Fact]
    public void Liberacao_so_da_forma_com_senha_grava_a_linha_forma_pagamento()
    {
        // Quem tem pdv.pagamento.consumo_interno lança a forma com "exige supervisor": o supervisor só precisou de
        // pdv.pagamento.forma_com_senha, então a linha não é consumo_interno (ele pode não ter a permissão da baixa).
        var venda = VendaComItens(5m);
        venda.IniciarPagamento();

        var p = venda.LancarBaixaInterna(Avarias with { ExigeSupervisor = true }, "lata amassada", Agora, DoSupervisor, AcaoLiberacao.FormaPagamento);

        Assert.Equal(Supervisor, p.Detalhe.AutorizadoPorId);
        Assert.Equal(AcaoLiberacao.FormaPagamento, Assert.Single(venda.Liberacoes).Acao);
        Assert.Throws<ArgumentException>(() => VendaComItens(5m).LancarBaixaInterna(Avarias, "lata amassada", Agora, DoSupervisor, AcaoLiberacao.DescontoTotal));
    }

    [Fact]
    public void Quem_tem_a_permissao_lanca_sem_a_linha_mas_com_o_motivo()
    {
        var venda = VendaComItens(5m);
        venda.IniciarPagamento();
        venda.LancarBaixaInterna(Avarias, "consumo da equipe", Agora);
        Assert.Empty(venda.Liberacoes);
        Assert.Equal("consumo da equipe", venda.Observacao);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("  ab  ")]
    public void Motivo_abaixo_de_3_caracteres_e_recusado_sem_lancar(string? motivo)
    {
        var venda = VendaComItens(5m);
        venda.IniciarPagamento();
        Assert.Contains("motivo da baixa interna", Assert.Throws<RegraNegocioException>(() => venda.LancarBaixaInterna(Avarias, motivo, Agora)).Message);
        Assert.Empty(venda.Pagamentos);
        Assert.Null(venda.Observacao);
    }

    [Fact]
    public void Motivo_nas_bordas_de_3_e_255_caracteres()
    {
        Assert.Equal("abc", Venda.ValidarMotivoBaixaInterna(" abc "));
        Assert.Equal(new string('x', 255), Venda.ValidarMotivoBaixaInterna(new string('x', 255) + "   "));
        Assert.Throws<RegraNegocioException>(() => Venda.ValidarMotivoBaixaInterna(new string('x', 256)));
    }

    [Fact]
    public void Remover_o_pagamento_limpa_o_motivo_e_a_venda_segue_comum()
    {
        var venda = VendaComItens(5m);
        venda.IniciarPagamento();
        var p = venda.LancarBaixaInterna(Avarias, "lata amassada", Agora);

        venda.RemoverPagamento(p.Sequencia);

        Assert.Null(venda.Observacao);
        Assert.False(venda.BaixaInterna);
        venda.LancarPagamento(Dinheiro, 5m, Agora);
        venda.Finalizar(Agora, Guid.CreateVersion7());
        Assert.Null(venda.Observacao);
    }

    [Fact]
    public void Lancamento_recusado_nao_deixa_o_motivo_na_venda()
    {
        var venda = VendaComItens(5m);
        venda.IniciarPagamento();
        // A liberação sem motivo derruba a operação inteira (Atomico): nem pagamento, nem observação.
        Assert.Throws<RegraNegocioException>(() => venda.LancarBaixaInterna(Avarias, "lata amassada", Agora, DoSupervisor with { Motivo = " " }));
        Assert.Empty(venda.Pagamentos);
        Assert.Null(venda.Observacao);
    }

    [Fact]
    public void Mistura_recusada_nas_duas_ordens()
    {
        var primeiroDinheiro = VendaComItens(10m);
        primeiroDinheiro.IniciarPagamento();
        primeiroDinheiro.LancarPagamento(Dinheiro, 4m, Agora);
        Assert.Equal(Venda.MensagemBaixaInternaMisturada,
            Assert.Throws<RegraNegocioException>(() => primeiroDinheiro.LancarBaixaInterna(Avarias, "lata amassada", Agora)).Message);
        Assert.Throws<RegraNegocioException>(() => primeiroDinheiro.PreverPagamento(Avarias, 6m));

        var primeiroBaixa = VendaComItens(10m);
        primeiroBaixa.AdicionarItem(Produto(3m), 1m, "2", Agora);
        primeiroBaixa.IniciarPagamento();
        primeiroBaixa.LancarBaixaInterna(Avarias, "lata amassada", Agora);
        primeiroBaixa.VoltarParaItens();
        primeiroBaixa.AdicionarItem(Produto(2m), 1m, "3", Agora);
        primeiroBaixa.IniciarPagamento();
        // O item incluído depois deixa um saldo: outra forma não entra junto da baixa, e a finalização recusa.
        Assert.Equal(Venda.MensagemBaixaInternaMisturada,
            Assert.Throws<RegraNegocioException>(() => primeiroBaixa.LancarPagamento(Dinheiro, 2m, Agora)).Message);
        Assert.Throws<RegraNegocioException>(() => primeiroBaixa.Finalizar(Agora, Guid.CreateVersion7()));
    }

    [Fact]
    public void Valor_sempre_o_total_e_a_forma_nao_lanca_pelo_pagamento_comum()
    {
        var venda = VendaComItens(10m);
        venda.IniciarPagamento();
        Assert.Contains("pelo total", Assert.Throws<RegraNegocioException>(() => venda.PreverPagamento(Avarias, 5m)).Message);
        Assert.Contains("pelo total", Assert.Throws<RegraNegocioException>(() => venda.PreverPagamento(Avarias, 15m)).Message);
        Assert.Equal((10m, 0m), venda.PreverPagamento(Avarias, 10m));
        Assert.Contains("motivo", Assert.Throws<RegraNegocioException>(() => venda.LancarPagamento(Avarias, 10m, Agora)).Message);
        Assert.Empty(venda.Pagamentos);
        Assert.Throws<RegraNegocioException>(() => venda.LancarBaixaInterna(Dinheiro, "lata amassada", Agora));
    }

    [Fact]
    public void Desconto_ou_acrescimo_manual_recusados_com_o_motivo()
    {
        var comDesconto = VendaComItens(10m);
        comDesconto.AplicarDescontoTotal(Desconto.EmReais(1m), 100m);
        comDesconto.IniciarPagamento();
        Assert.Equal(Venda.MensagemBaixaInternaComDesconto, comDesconto.MotivoBaixaInternaRecusada());
        Assert.Equal(Venda.MensagemBaixaInternaComDesconto,
            Assert.Throws<RegraNegocioException>(() => comDesconto.LancarBaixaInterna(Avarias, "lata amassada", Agora)).Message);

        var comDescontoItem = VendaComItens(10m);
        comDescontoItem.AplicarDescontoItem(1, Desconto.EmReais(1m), 100m);
        Assert.Equal(Venda.MensagemBaixaInternaComDesconto, comDescontoItem.MotivoBaixaInternaRecusada());

        var comAcrescimo = VendaComItens(10m);
        comAcrescimo.AplicarAcrescimoTotal(2m);
        Assert.Equal(Venda.MensagemBaixaInternaComDesconto, comAcrescimo.MotivoBaixaInternaRecusada());

        // Tirado o desconto, a baixa entra.
        comDesconto.VoltarParaItens();
        comDesconto.RemoverDescontoTotal();
        comDesconto.IniciarPagamento();
        Assert.Null(comDesconto.MotivoBaixaInternaRecusada());
        comDesconto.LancarBaixaInterna(Avarias, "lata amassada", Agora);
    }

    [Fact]
    public void Preco_abaixado_a_mao_e_recusado_como_desconto_e_acima_da_tabela_e_aceito()
    {
        // O Ctrl+F6 (F3-B16) que abaixa o preço é desconto manual para o Core (entra no teto de desconto): a baixa o recusa.
        var reduzido = VendaComItens(10m);
        Assert.True(reduzido.AlterarPrecoItem(1, 2m, 100m).Aplicado);
        Assert.Equal(8m, reduzido.Itens[0].ReducaoPrecoManual);
        reduzido.IniciarPagamento();
        Assert.Equal(Venda.MensagemBaixaInternaComPrecoReduzido, reduzido.MotivoBaixaInternaRecusada());
        Assert.Equal(Venda.MensagemBaixaInternaComPrecoReduzido,
            Assert.Throws<RegraNegocioException>(() => reduzido.LancarBaixaInterna(Avarias, "lata amassada", Agora)).Message);
        Assert.Empty(reduzido.Pagamentos);

        // O preço acima da tabela não reduz nada: a baixa entra.
        var acima = VendaComItens(10m);
        Assert.True(acima.AlterarPrecoItem(1, 12m, 100m).Aplicado);
        acima.IniciarPagamento();
        Assert.Null(acima.MotivoBaixaInternaRecusada());
        Assert.Equal(12m, acima.LancarBaixaInterna(Avarias, "lata amassada", Agora).Valor);
    }

    [Fact]
    public void Promocao_automatica_e_aceita_e_a_baixa_vale_pelo_total_com_ela()
    {
        // A promoção grava só o DescontoPromocao (nunca o DescontoItem nem o DescontoTotal): não é desconto do operador.
        var lata = Produto("CERV BRAHMA LT 350ML", 3.49m);
        var leve3 = new Promocao(Guid.CreateVersion7(), "LEVE 3 PAGUE 2", new RegraPromocao.LevePague(3, 2)) { Produtos = new HashSet<Guid> { lata.Id } };
        var venda = VendaPreco();
        venda.DefinirPromocoes(new PromocoesDaVenda([leve3], Agora));
        var item = venda.AdicionarItem(Lido(lata), 3m, "1", Agora);
        Assert.Equal(3.49m, item.DescontoPromocao);
        venda.IniciarPagamento();

        Assert.Null(venda.MotivoBaixaInternaRecusada());
        var p = venda.LancarBaixaInterna(Avarias, "consumo da equipe", Agora);

        Assert.Equal(6.98m, p.Valor);
        Assert.Equal(3.49m, item.DescontoPromocao);
        Assert.True(venda.Quitada);
        venda.Finalizar(Agora, Guid.CreateVersion7());
        Assert.True(venda.BaixaInterna);
    }

    [Fact]
    public void Cascos_emprestados_trazidos_e_descontados_recusados()
    {
        var emprestados = VendaPreco();
        var cerveja = emprestados.AdicionarItem(Lido(Original600()), 6m, "0600", Agora);
        emprestados.IdentificarCliente(null, null, Guid.CreateVersion7());
        emprestados.RegistrarCascosTrazidos(cerveja.Sequencia, 0m, Garrafa, Agora, emprestados: 6);
        Assert.Contains("emprestado", emprestados.MotivoBaixaInternaRecusada());

        var trazidos = VendaPreco();
        var outra = trazidos.AdicionarItem(Lido(Original600()), 6m, "0600", Agora);
        trazidos.RegistrarCascosTrazidos(outra.Sequencia, 6m, Garrafa, Agora);
        Assert.Contains("vazio trazido", trazidos.MotivoBaixaInternaRecusada());

        var descontados = VendaPreco();
        descontados.AdicionarItem(Lido(Brahma()), 6m, "1", Agora);
        descontados.DescontarCascos(Garrafa, 3, Agora);
        Assert.Contains("crédito de casco", descontados.MotivoBaixaInternaRecusada());

        // O casco cobrado (a garrafa que saiu) é aceito: a nuvem dá a saída dele como BAIXA_INTERNA (F3-B51).
        var cobrado = VendaPreco();
        var item = cobrado.AdicionarItem(Lido(Original600()), 6m, "0600", Agora);
        cobrado.RegistrarCascosTrazidos(item.Sequencia, 0m, Garrafa, Agora);
        Assert.Null(cobrado.MotivoBaixaInternaRecusada());
    }

    [Fact]
    public void Cancelamento_so_cancela_a_baixa_sem_tirar_dinheiro_da_gaveta()
    {
        var venda = VendaComItens(5m);
        venda.IniciarPagamento();
        var p = venda.LancarBaixaInterna(Avarias, "lata amassada", Agora);

        var opcao = Assert.Single(RegrasEstorno.Opcoes(p));

        Assert.Equal(EstornoPagamento.CreditoCancelado, opcao.Estorno);
        Assert.Contains("Cancelar a baixa", opcao.Descricao);
        Assert.False(EstornoPagamento.GeraMovimento(opcao.Estorno));
        Assert.False(EstornoPagamento.SaiDaGaveta(opcao.Estorno));
    }

    [Fact]
    public void Troca_de_uma_baixa_interna_e_recusada()
    {
        var item = new ItemOrigemTroca(Guid.CreateVersion7(), 1, Guid.CreateVersion7(), null, null, "CERVEJA", 2m, 10m, 0m, false, null, false, false);
        var baixa = new VendaOrigemTroca(Guid.CreateVersion7(), 10, 2, new DateOnly(2026, 10, 29), null, false, true, [item], BaixaInterna: true);
        var escolhido = RegrasTroca.Escolher(item, 1m, DestinoTroca.Estoque);

        var recusa = RegrasTroca.Validar(baixa, [escolhido], ResolucaoTroca.ValeTroca, "defeito", true, null, null);

        Assert.Equal(RecusaTroca.BaixaInterna, recusa);
        Assert.Equal("Baixa interna não tem troca; para desfazer, cancele a baixa.", RegrasTroca.Mensagem(recusa));
        Assert.Equal(RecusaTroca.Nenhuma, RegrasTroca.Validar(baixa with { BaixaInterna = false }, [escolhido], ResolucaoTroca.ValeTroca, "defeito", true, null, null));
    }

    [Fact]
    public void Fechamento_nao_lista_a_forma_nem_com_zero_pelas_duas_origens()
    {
        var dinheiro = new FormaCaixa(Guid.CreateVersion7(), "Dinheiro", "dinheiro");
        var avarias = new FormaCaixa(Avarias.Id, "Avarias", RegrasFormaPagamento.TipoBaixaInterna);
        var pix = new FormaCaixa(Guid.CreateVersion7(), "PIX", "pix");

        // Oferecida na loja, sem baixa na sessão.
        var semBaixa = ApuracaoCaixa.Calcular(100m, [new PagamentoApurado(dinheiro, 20m)], [], dinheiro, [dinheiro, avarias, pix]);
        Assert.DoesNotContain(semBaixa.Formas, f => f.Forma.Id == avarias.Id);
        Assert.Contains(semBaixa.Formas, f => f.Forma.Id == pix.Id);

        // Com baixa na sessão (os pagamentos) e fora das oferecidas: também não aparece, e a gaveta não muda.
        var comBaixa = ApuracaoCaixa.Calcular(100m, [new PagamentoApurado(dinheiro, 20m), new PagamentoApurado(avarias, 35m)], [], dinheiro, [dinheiro]);
        Assert.DoesNotContain(comBaixa.Formas, f => f.Forma.Id == avarias.Id);
        Assert.Equal(120m, comBaixa.DinheiroGaveta);
        Assert.Equal(120m, comBaixa.TotalCalculado);
    }

    [Fact]
    public void Resumo_diario_traz_a_baixa_em_linha_propria_fora_do_total_e_do_ticket()
    {
        var periodo = new PeriodoResumo(Agora.AddHours(-1), Agora.AddHours(1), "hoje");
        var dinheiro = new FormaCaixa(Guid.CreateVersion7(), "Dinheiro", "dinheiro");
        var avarias = new FormaCaixa(Avarias.Id, "Avarias", RegrasFormaPagamento.TipoBaixaInterna);
        VendaResumo Venda(decimal total, FormaCaixa forma) =>
            new(null, StatusVenda.Finalizada, Agora, null, total, 0m, 0, 0m, [new PagamentoApurado(forma, total)]);

        var resumo = ResumoDiario.Montar(periodo, [Venda(30m, dinheiro), Venda(10m, dinheiro), Venda(7.50m, avarias)], [], valoresOcultos: true);

        Assert.Equal((2, 0m), (resumo.QtdVendas, resumo.TotalVendas));
        Assert.Equal((1, 7.50m), (resumo.QtdBaixasInternas, resumo.TotalBaixasInternas));
        Assert.DoesNotContain(resumo.Formas, f => f.Descricao == "Avarias");
        var aberto = ResumoDiario.Montar(periodo, [Venda(30m, dinheiro), Venda(10m, dinheiro), Venda(7.50m, avarias)], []);
        Assert.Equal((40m, 20m), (aberto.TotalVendas, aberto.TicketMedio));
    }

    [Fact]
    public void Resumo_diario_deixa_a_baixa_cancelada_fora_das_canceladas()
    {
        // Cancelada, a baixa fica sem pagamento aprovado (todos estornados): reconhecida pelos estornados, não é venda
        // cancelada (nem baixa do período, porque não está mais finalizada).
        var periodo = new PeriodoResumo(Agora.AddHours(-1), Agora.AddHours(1), "hoje");
        var dinheiro = new FormaCaixa(Guid.CreateVersion7(), "Dinheiro", "dinheiro");
        var avarias = new FormaCaixa(Avarias.Id, "Avarias", RegrasFormaPagamento.TipoBaixaInterna);
        VendaResumo Cancelada(decimal total, FormaCaixa forma) =>
            new(null, StatusVenda.Cancelada, Agora, Agora, total, 0m, 0, 0m, [], [new PagamentoApurado(forma, total)]);

        var baixaCancelada = Cancelada(30m, avarias);
        Assert.True(baixaCancelada.BaixaInterna);
        var resumo = ResumoDiario.Montar(periodo, [baixaCancelada, Cancelada(12m, dinheiro)], []);

        Assert.Equal((1, 12m), (resumo.QtdCanceladas, resumo.TotalCanceladas));
        Assert.Equal((0, 0m), (resumo.QtdBaixasInternas, resumo.TotalBaixasInternas));
        Assert.Equal(0, resumo.QtdVendas);

        // A finalizada com um estornado comum e a baixa aprovada segue pelos aprovados.
        var finalizada = new VendaResumo(null, StatusVenda.Finalizada, Agora, null, 7m, 0m, 0, 0m, [new PagamentoApurado(avarias, 7m)],
            [new PagamentoApurado(dinheiro, 7m)]);
        Assert.True(finalizada.BaixaInterna);
    }
}
