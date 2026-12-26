using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// O vale como pagamento no caixa (PDV 16.11, 13.3, 21.2; F3-B46): a forma liberada por parâmetro, o pagamento ≤ saldo e
/// ≤ falta sem troco, uma vez por venda, o id da reserva, o limite de tentativas (D227), o estorno único e o fechamento.
/// </summary>
public class ValePagamentoTests
{
    private static readonly FormaPagamentoInfo FormaVale = new(Guid.CreateVersion7(), "Vale-troca", "99", "vale", PermiteTroco: false, ValeLiberado: true);

    private static readonly DateOnly Hoje = new(2026, 10, 29);

    private static ValeParaPagamento Vale(decimal saldo = 30m, string status = "ativo", DateOnly? validade = null, Guid? pagamento = null) =>
        new(Guid.CreateVersion7(), "VC000100018", status, saldo, validade ?? Hoje.AddDays(30), null, Online: false, pagamento);

    [Fact]
    public void Forma_vale_so_aparece_liberada_pelo_parametro_e_nunca_da_troco()
    {
        var semRecurso = FormaVale with { ValeLiberado = false };
        Assert.Equal(FluxoPagamento.Indisponivel, semRecurso.Fluxo);
        Assert.Equal(FluxoPagamento.Vale, FormaVale.Fluxo);
        Assert.False((FormaVale with { PermiteTroco = true }).DaTroco);
        // A integração da forma vem antes: um vale "com integração" continua fora.
        Assert.Equal(FluxoPagamento.Indisponivel, (FormaVale with { Integracao = IntegracaoForma.Tef }).Fluxo);
    }

    [Fact]
    public void Paga_parte_da_venda_com_o_id_da_reserva_e_o_vale_no_pagamento()
    {
        var venda = VendaComItens(50m);
        venda.IniciarPagamento();
        var reserva = Guid.CreateVersion7();
        var vale = Vale(30m, pagamento: reserva);
        var p = venda.LancarPagamento(FormaVale, 30m, Agora, vale: vale);
        Assert.Equal(reserva, p.Id);
        Assert.Equal(vale.Id, p.ValeId);
        Assert.Equal(20m, venda.Falta);
        Assert.Equal(0m, venda.Troco);
        Assert.Single(venda.PagamentosEmVale);
        Assert.Equal(0m, vale.SaldoRestante(30m));
    }

    [Fact]
    public void Recusa_acima_do_saldo_acima_da_falta_sem_vale_e_o_mesmo_vale_duas_vezes()
    {
        var venda = VendaComItens(20m);
        venda.IniciarPagamento();
        Assert.Contains("saldo", Assert.Throws<RegraNegocioException>(() => venda.LancarPagamento(FormaVale, 10.01m, Agora, vale: Vale(10m))).Message);
        Assert.Contains("troco", Assert.Throws<RegraNegocioException>(() => venda.LancarPagamento(FormaVale, 20.01m, Agora, vale: Vale(50m))).Message);
        Assert.Throws<RegraNegocioException>(() => venda.LancarPagamento(FormaVale, 5m, Agora));
        Assert.Throws<RegraNegocioException>(() => venda.LancarPagamento(Dinheiro, 5m, Agora, vale: Vale()));
        var vale = Vale(50m);
        venda.LancarPagamento(FormaVale, 5m, Agora, vale: vale);
        Assert.Contains("já está nesta venda", Assert.Throws<RegraNegocioException>(() => venda.LancarPagamento(FormaVale, 5m, Agora, vale: vale)).Message);
        Assert.Single(venda.Pagamentos);
    }

    [Fact]
    public void Situacao_do_vale_para_pagar_hoje()
    {
        Assert.Equal(SituacaoVale.Utilizavel, RegrasVale.Situacao(Vale(), Hoje));
        Assert.Equal(SituacaoVale.Vencido, RegrasVale.Situacao(Vale(validade: Hoje.AddDays(-1)), Hoje));
        Assert.Equal(SituacaoVale.Utilizavel, RegrasVale.Situacao(Vale(validade: Hoje), Hoje));
        Assert.Equal(SituacaoVale.SemSaldo, RegrasVale.Situacao(Vale(0m), Hoje));
        Assert.Equal(SituacaoVale.Usado, RegrasVale.Situacao(Vale(0m, "utilizado"), Hoje));
        Assert.Equal(SituacaoVale.Cancelado, RegrasVale.Situacao(Vale(status: "cancelado"), Hoje));
        Assert.Equal(SituacaoVale.Expirado, RegrasVale.Situacao(Vale(status: "expirado"), Hoje));
        Assert.Contains("venceu em", RegrasVale.Mensagem(SituacaoVale.Vencido, Vale(validade: Hoje.AddDays(-1))));
        Assert.Equal(20m, RegrasVale.ValorSugerido(30m, 20m));
        Assert.Equal(0m, RegrasVale.ValorSugerido(-5m, 20m));
    }

    [Fact]
    public void Quinto_erro_seguido_bloqueia_por_15_minutos_e_o_bloqueio_vencido_recomeca_a_contagem()
    {
        int erros = 0;
        DateTimeOffset? ate = null;
        for (var i = 1; i < RegrasVale.ErrosParaBloquear; i++)
        {
            (erros, ate, var bloqueou) = RegrasVale.RegistrarErro(erros, ate, Agora);
            Assert.False(bloqueou);
            Assert.Equal(RegrasVale.ErrosParaBloquear - i, RegrasVale.Restantes(erros));
        }

        (erros, ate, var quinto) = RegrasVale.RegistrarErro(erros, ate, Agora);
        Assert.True(quinto);
        Assert.Equal(Agora + RegrasVale.DuracaoBloqueio, ate);
        Assert.True(RegrasVale.Bloqueado(ate, Agora.AddMinutes(14)));
        Assert.False(RegrasVale.Bloqueado(ate, Agora.AddMinutes(15)));
        var depois = RegrasVale.RegistrarErro(erros, ate, Agora.AddMinutes(16));
        Assert.Equal((1, (DateTimeOffset?)null, false), depois);
    }

    [Fact]
    public void Conferencia_dos_4_digitos_contra_o_resumo()
    {
        var codigo = CodigoVale.MontarVale(1, 1, 18);
        var resumo = ConferenciaVale.Resumir(codigo, "4821");
        Assert.True(ConferenciaVale.Conferir(codigo, "4821", resumo));
        Assert.False(ConferenciaVale.Conferir(codigo, "4822", resumo));
        Assert.False(ConferenciaVale.Conferir(codigo, null, resumo));
    }

    [Fact]
    public void Cancelamento_do_vale_tem_opcao_unica_e_sai_do_calculado_sem_movimento()
    {
        var pagamento = new PagamentoVenda(Guid.CreateVersion7(), 1, Guid.CreateVersion7(), "Vale-troca", "99", "vale", 10m, null, 0m, StatusPagamento.Aprovado, true, 0m);
        var opcoes = RegrasEstorno.Opcoes(pagamento);
        Assert.Equal([EstornoPagamento.ValeRestituido], opcoes.Select(o => o.Estorno));
        Assert.Contains("nada sai da gaveta", opcoes[0].Descricao);
        Assert.True(EstornoPagamento.SaiDoCalculado(EstornoPagamento.ValeRestituido, lancaQuitada: true));
        Assert.False(EstornoPagamento.GeraMovimento(EstornoPagamento.ValeRestituido));
        Assert.False(EstornoPagamento.SaiDaGaveta(EstornoPagamento.ValeRestituido));
    }

    [Fact]
    public void Fechamento_preenche_o_vale_com_o_calculado_sem_o_operador_contar()
    {
        var dinheiro = new FormaCaixa(Guid.CreateVersion7(), "Dinheiro", "dinheiro");
        var vale = new FormaCaixa(Guid.CreateVersion7(), "Vale-troca", "vale");
        var apuracao = ApuracaoCaixa.Calcular(100m, [new PagamentoApurado(dinheiro, 20m), new PagamentoApurado(vale, 30m)], [], dinheiro, [dinheiro, vale]);
        var cego = new FechamentoCego(apuracao, RegrasFechamento.PadraoDono, podeVerCalculado: false);
        Assert.Equal([dinheiro.Id], cego.FormasContadas.Select(f => f.Forma.Id));
        // O que viesse da tela para o vale é ignorado: vale o calculado.
        cego.Contar(new Dictionary<Guid, decimal> { [dinheiro.Id] = 120m, [vale.Id] = 999m });
        var conferido = cego.Confirmar(zeraCaixa: true, null);
        var linhaVale = conferido.Formas.Single(f => f.Apurada.Forma.Id == vale.Id);
        Assert.True(linhaVale.PreenchidoAutomatico);
        Assert.Equal(30m, linhaVale.Digitado);
        Assert.Equal(0m, linhaVale.Diferenca);
        Assert.False(conferido.Formas.Single(f => f.Apurada.Forma.Id == dinheiro.Id).PreenchidoAutomatico);
        Assert.Equal(150m, conferido.TotalDigitado);
        Assert.Equal(120m, conferido.TotalContadoPeloOperador);
    }
}
