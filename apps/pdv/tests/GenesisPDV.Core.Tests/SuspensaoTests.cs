using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>Suspender e recuperar a venda (PDV 22.3; F3-B23): as transições e as recusas do Core.</summary>
public class SuspensaoTests
{
    private static readonly Guid SessaoA = Guid.Parse("01a18760-0000-7000-8000-00000000000a");
    private static readonly Guid SessaoB = Guid.Parse("01a18760-0000-7000-8000-00000000000b");
    private static readonly Guid OutroOperador = Guid.Parse("01a18760-0000-7000-8000-0000000000cc");

    private static Venda VendaNaSessao(Guid sessao, params decimal[] valores)
    {
        var venda = Venda.Iniciar(Guid.CreateVersion7(), 7, Contexto with { SessaoCaixaId = sessao }, Operador, Agora);
        foreach (var valor in valores)
        {
            venda.AdicionarItem(Produto(valor), 1m, "1", Agora);
        }

        return venda;
    }

    [Fact]
    public void Suspende_a_venda_em_andamento_e_a_recupera_como_estava()
    {
        var venda = VendaNaSessao(SessaoA, 10m, 5.50m);
        venda.AplicarDescontoItem(1, Desconto.EmReais(1m), 100m);
        var total = venda.Total;

        venda.Suspender();
        Assert.Equal(StatusVenda.Suspensa, venda.Status);
        Assert.True(venda.Suspensa);
        Assert.False(venda.Aberta);
        Assert.Throws<RegraNegocioException>(() => venda.AdicionarItem(Produto(1m), 1m, "1", Agora));

        venda.Recuperar(Operador, SessaoA);
        Assert.Equal(StatusVenda.EmAndamento, venda.Status);
        Assert.True(venda.Aberta);
        Assert.Equal(total, venda.Total);
        Assert.Equal(SessaoA, venda.SessaoCaixaId);
        Assert.Equal(1m, venda.Itens[0].DescontoItem);
    }

    [Fact]
    public void Suspende_na_tela_de_pagamento_com_dinheiro_lancado_e_volta_aos_itens()
    {
        var venda = VendaNaSessao(SessaoA, 30m);
        venda.IniciarPagamento();
        venda.LancarPagamento(Dinheiro, 10m, Agora);

        venda.Suspender();
        venda.Recuperar(Operador, SessaoA);

        Assert.Equal(StatusVenda.EmAndamento, venda.Status);
        Assert.Equal(10m, venda.Pago);
        Assert.Equal(20m, venda.Falta);
    }

    [Fact]
    public void Recusa_a_suspensao_com_pagamento_eletronico_e_sem_item()
    {
        var comPix = VendaNaSessao(SessaoA, 30m);
        comPix.IniciarPagamento();
        comPix.LancarPagamento(Pix, 10m, Agora, pix: PixConfirmado);
        var erro = Assert.Throws<RegraNegocioException>(comPix.Suspender);
        Assert.Equal(Venda.MensagemSuspensaoComEletronico, erro.Message);
        Assert.Equal(StatusVenda.EmPagamento, comPix.Status);

        var vazia = VendaNaSessao(SessaoA, 3m);
        vazia.CancelarItem(1, Operador, Agora, 100m);
        Assert.Equal(Venda.MensagemSuspensaoSemItens, Assert.Throws<RegraNegocioException>(vazia.Suspender).Message);
    }

    [Fact]
    public void Recusa_suspender_de_novo_e_recuperar_a_que_nao_esta_suspensa()
    {
        var venda = VendaNaSessao(SessaoA, 3m);
        Assert.Throws<RegraNegocioException>(() => venda.Recuperar(Operador, SessaoA));
        venda.Suspender();
        Assert.Throws<RegraNegocioException>(venda.Suspender);
        Assert.Throws<RegraNegocioException>(venda.IniciarPagamento);
    }

    [Fact]
    public void A_suspensa_e_cancelada_sem_voltar_a_tela()
    {
        var venda = VendaNaSessao(SessaoA, 3m);
        venda.Suspender();
        venda.Cancelar(Operador, "cliente desistiu da compra", Agora);
        Assert.Equal(StatusVenda.Cancelada, venda.Status);
        Assert.Throws<RegraNegocioException>(venda.Suspender);
    }

    [Fact]
    public void Recuperar_em_outra_sessao_passa_a_venda_para_a_atual_e_para_quem_recupera()
    {
        var venda = VendaNaSessao(SessaoA, 3m);
        venda.Suspender();
        Assert.True(venda.DeOutraSessao(SessaoB));
        Assert.False(venda.DeOutraSessao(SessaoA));
        Assert.False(venda.DeOutraSessao(null));

        venda.Recuperar(OutroOperador, SessaoB);
        Assert.Equal(SessaoB, venda.SessaoCaixaId);
        Assert.Equal(OutroOperador, venda.OperadorId);
    }

    [Fact]
    public void Recusa_levar_para_outra_sessao_a_suspensa_com_pagamento()
    {
        var venda = VendaNaSessao(SessaoA, 30m);
        venda.IniciarPagamento();
        venda.LancarPagamento(Dinheiro, 10m, Agora);
        venda.Suspender();

        var erro = Assert.Throws<RegraNegocioException>(() => venda.Recuperar(OutroOperador, SessaoB));
        Assert.Equal(Venda.MensagemRecuperarComPagamentoDeOutraSessao, erro.Message);
        Assert.Equal(StatusVenda.Suspensa, venda.Status);
        Assert.Equal(SessaoA, venda.SessaoCaixaId);
        Assert.Equal(Operador, venda.OperadorId);

        // Na mesma sessão, segue com o dinheiro lançado.
        venda.Recuperar(OutroOperador, SessaoA);
        Assert.Equal(10m, venda.Pago);
    }

    [Fact]
    public void Terminal_sem_sessao_recupera_sem_mudar_a_sessao()
    {
        var venda = NovaVenda();
        venda.AdicionarItem(Produto(2m), 1m, "1", Agora);
        venda.Suspender();
        venda.Recuperar(Operador, null);
        Assert.Null(venda.SessaoCaixaId);
        Assert.Equal(StatusVenda.EmAndamento, venda.Status);
    }
}
