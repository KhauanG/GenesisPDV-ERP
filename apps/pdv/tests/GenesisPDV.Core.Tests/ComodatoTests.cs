using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.CatalogoTeste;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// Comodato de cascos na venda (PDV 10.12 [PDV-2]; Fase 3, F3-B40; D84, D209): os faltantes que o cliente leva emprestados
/// não viram item, sobem nos <c>emprestados</c> do bloco <c>vasilhames</c> com a pessoa e acompanham o item cheio e o
/// cliente. A chave, a permissão, o recurso da nuvem e o limite por cliente são do serviço (App.Tests).
/// </summary>
public class ComodatoTests
{
    private static readonly Guid Cliente = Guid.Parse("01a18799-0000-7000-8000-00000000c11e");
    private static readonly Guid OutroCliente = Guid.Parse("01a18799-0000-7000-8000-00000000c22e");

    private static (Venda Venda, ItemVenda Cerveja) SeisCervejasDoCliente()
    {
        var venda = VendaPreco();
        var cerveja = venda.AdicionarItem(Lido(Original600()), 6m, "0600", Agora);
        venda.IdentificarCliente(null, null, Cliente);
        return (venda, cerveja);
    }

    [Fact]
    public void Faltantes_emprestados_em_parte_nao_viram_item_e_sobem_com_a_pessoa()
    {
        var (venda, cerveja) = SeisCervejasDoCliente();

        var casco = venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, Garrafa, Agora, emprestados: 1)!;

        Assert.Equal(1m, casco.Quantidade);
        Assert.Equal(new SituacaoCascos(6m, 1m, 4m, 1m), venda.Cascos(cerveja.Sequencia));
        var emprestado = Assert.Single(venda.CascosEmprestados);
        Assert.Equal((cerveja.Id, Garrafa.Id, 1, 2.50m), (emprestado.ItemVendaId, emprestado.ProdutoVasilhameId, emprestado.Quantidade, emprestado.ValorReferencia));
        Assert.Equal([new ResumoVasilhame(Garrafa.Id, 4m, 1m, 1m, Cliente)], venda.ResumoVasilhames());
        Assert.Equal(59.40m + 2.50m, venda.Total);
        Assert.Equal(1, venda.TotalEmprestados);
    }

    [Fact]
    public void Todos_os_faltantes_emprestados_cancelam_o_casco_cobrado_e_o_total_volta_ao_dos_cheios()
    {
        var (venda, cerveja) = SeisCervejasDoCliente();
        var cobrado = venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, Garrafa, Agora)!;
        Assert.Equal(2m, cobrado.Quantidade);

        Assert.Null(venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, Garrafa, Agora, emprestados: 2));

        Assert.True(cobrado.Cancelado);
        Assert.Equal("Cascos emprestados ao cliente", cobrado.MotivoCancelamento);
        Assert.Equal(59.40m, venda.Total);
        Assert.Equal([new ResumoVasilhame(Garrafa.Id, 4m, 0m, 2m, Cliente)], venda.ResumoVasilhames());

        // Responder de novo sem empréstimo o desfaz: os dois voltam a cobrados.
        var deNovo = venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, Garrafa, Agora)!;
        Assert.Equal(2m, deNovo.Quantidade);
        Assert.Empty(venda.CascosEmprestados);
    }

    [Fact]
    public void Sem_cliente_acima_dos_faltantes_ou_com_casco_sem_preco_o_emprestimo_e_recusado()
    {
        var venda = VendaPreco();
        var cerveja = venda.AdicionarItem(Lido(Original600()), 6m, "0600", Agora);
        Assert.Equal(Venda.MensagemComodatoSemCliente,
            Assert.Throws<RegraNegocioException>(() => venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, Garrafa, Agora, emprestados: 2)).Message);

        venda.IdentificarCliente(null, null, Cliente);
        Assert.Contains("de 0 a 2", Assert.Throws<RegraNegocioException>(() =>
            venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, Garrafa, Agora, emprestados: 3)).Message);
        Assert.Throws<RegraNegocioException>(() => venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, Garrafa, Agora, emprestados: -1));

        var semPreco = Garrafa with { PrecoVenda = 0m, Precos = null };
        var outra = VendaPreco();
        var cheio = outra.AdicionarItem(Lido(Original600()), 1m, "0600", Agora);
        outra.IdentificarCliente(null, null, Cliente);
        Assert.Contains("sem preço", Assert.Throws<RegraNegocioException>(() =>
            outra.RegistrarCascosTrazidos(cheio.Sequencia, 0m, semPreco, Agora, emprestados: 1)).Message);
        Assert.Empty(outra.CascosEmprestados);
        Assert.Empty(venda.CascosEmprestados);
    }

    [Fact]
    public void Liberacao_do_supervisor_grava_a_linha_comodato_e_o_saldo_liberado()
    {
        var (venda, cerveja) = SeisCervejasDoCliente();

        venda.RegistrarCascosTrazidos(cerveja.Sequencia, 0m, Garrafa, Agora, emprestados: 6,
            liberacao: new Liberacao(Supervisor, 0m, " Cliente antigo ", Agora), saldoLiberadoAte: 10);

        var linha = Assert.Single(venda.Liberacoes);
        Assert.Equal((AcaoLiberacao.Comodato, cerveja.Id, (decimal?)null, "Cliente antigo"), (linha.Acao, linha.ItemVendaId, linha.ValorPct, linha.Motivo));
        Assert.Equal(10, venda.ComodatoLiberadoAte);

        // Responder de novo com menos (sem liberação nova) mantém o que o supervisor liberou.
        venda.RegistrarCascosTrazidos(cerveja.Sequencia, 2m, Garrafa, Agora, emprestados: 4);
        Assert.Equal((4, 10), (venda.TotalEmprestados, venda.ComodatoLiberadoAte));

        Assert.Throws<RegraNegocioException>(() => venda.RegistrarCascosTrazidos(cerveja.Sequencia, 0m, Garrafa, Agora, emprestados: 6,
            liberacao: new Liberacao(Supervisor, 0m, "  ", Agora)));
        Assert.Equal(4, venda.TotalEmprestados);
    }

    [Fact]
    public void Diminuir_o_cheio_limita_o_emprestimo_e_cancelar_o_cheio_o_desfaz()
    {
        var (venda, cerveja) = SeisCervejasDoCliente();
        venda.RegistrarCascosTrazidos(cerveja.Sequencia, 1m, Garrafa, Agora, emprestados: 3);
        Assert.Equal(new SituacaoCascos(6m, 2m, 1m, 3m), venda.Cascos(cerveja.Sequencia));

        venda.AlterarQuantidade(cerveja.Sequencia, 4m, 0m);
        Assert.Equal(new SituacaoCascos(4m, 2m, 0m, 2m), venda.Cascos(cerveja.Sequencia));

        venda.AlterarQuantidade(cerveja.Sequencia, 2m, 0m);
        Assert.Equal(new SituacaoCascos(2m, 2m, 0m, 0m), venda.Cascos(cerveja.Sequencia));
        Assert.Empty(venda.CascosEmprestados);

        venda.RegistrarCascosTrazidos(cerveja.Sequencia, 0m, Garrafa, Agora, emprestados: 2);
        venda.CancelarItem(cerveja.Sequencia, Operador, Agora, 0m);
        Assert.Empty(venda.CascosEmprestados);
        Assert.Empty(venda.ResumoVasilhames());
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Trocar_ou_retirar_o_cliente_volta_o_emprestimo_a_casco_cobrado_com_aviso(bool trocar)
    {
        var (venda, cerveja) = SeisCervejasDoCliente();
        venda.RegistrarCascosTrazidos(cerveja.Sequencia, 2m, Garrafa, Agora, emprestados: 3);
        _ = venda.ConsumirAvisos();
        var totalAntes = venda.Total;

        if (trocar)
        {
            venda.IdentificarCliente(null, null, OutroCliente, Agora);
        }
        else
        {
            venda.RemoverCliente(Agora);
        }

        Assert.Empty(venda.CascosEmprestados);
        Assert.Equal(new SituacaoCascos(6m, 4m, 2m, 0m), venda.Cascos(cerveja.Sequencia));
        Assert.Equal(totalAntes + 7.50m, venda.Total);
        Assert.Contains("3 casco(s) emprestado(s) passaram a cobrados", Assert.Single(venda.ConsumirAvisos()), StringComparison.Ordinal);
        Assert.Equal([new ResumoVasilhame(Garrafa.Id, 2m, 4m, 0m, null)], venda.ResumoVasilhames());
    }

    [Fact]
    public void So_o_documento_na_nota_do_mesmo_cliente_nao_mexe_no_emprestimo_e_na_tela_de_pagamento_a_troca_e_recusada()
    {
        var (venda, cerveja) = SeisCervejasDoCliente();
        venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, Garrafa, Agora, emprestados: 2);

        venda.IdentificarCliente("52998224725", "FULANO", Cliente, Agora);
        Assert.Equal(2, venda.TotalEmprestados);

        venda.IniciarPagamento();
        Assert.Contains("volte aos itens", Assert.Throws<RegraNegocioException>(() => venda.RemoverCliente(Agora)).Message);
        Assert.Equal((Cliente, 2), (venda.ClienteId, venda.TotalEmprestados));
    }

    [Fact]
    public void Venda_restaurada_volta_com_os_emprestados_e_nao_os_manda_como_devolvidos()
    {
        var (venda, cerveja) = SeisCervejasDoCliente();
        venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, Garrafa, Agora, emprestados: 2);
        var estado = new EstadoVenda(
            venda.Id, venda.Numero, venda.NumeroExibicao, venda.LojaId, venda.CaixaId, venda.NumeroCaixa, venda.TerminalId, venda.SessaoCaixaId,
            venda.Modo, venda.Status, venda.StatusFiscal, venda.OperadorId, venda.TipoPreco, venda.DescontoTotal, venda.DescontoTotalPct,
            venda.AcrescimoTotal, venda.IniciadaEm, ClienteId: Cliente);

        var semTabela = Venda.Restaurar(estado, venda.Itens, venda.Pagamentos);
        semTabela.RegistrarProdutos([.. venda.Snapshots.Select(s => s.Value)], null, Agora);
        // Sem a tabela local (o defeito que o F3-B40 corrige), os 2 emprestados subiriam como devolvidos.
        Assert.Equal(6m, Assert.Single(semTabela.ResumoVasilhames()).Devolvidos);

        var recuperada = Venda.Restaurar(estado, venda.Itens, venda.Pagamentos, cascosEmprestados: venda.CascosEmprestados);
        recuperada.RegistrarProdutos([.. venda.Snapshots.Select(s => s.Value)], null, Agora);
        Assert.Equal([new ResumoVasilhame(Garrafa.Id, 4m, 0m, 2m, Cliente)], recuperada.ResumoVasilhames());
        Assert.Equal(venda.Total, recuperada.Total);
        Assert.Equal("GARRAFA 600ML RETORNÁVEL", recuperada.DescricaoCasco(Garrafa.Id));
    }

    [Fact]
    public void Emprestimo_sem_item_da_venda_reidratada_entra_pelo_casco()
    {
        var (venda, _) = SeisCervejasDoCliente();
        var estado = new EstadoVenda(
            venda.Id, venda.Numero, venda.NumeroExibicao, venda.LojaId, venda.CaixaId, venda.NumeroCaixa, venda.TerminalId, venda.SessaoCaixaId,
            venda.Modo, venda.Status, venda.StatusFiscal, venda.OperadorId, venda.TipoPreco, venda.DescontoTotal, venda.DescontoTotalPct,
            venda.AcrescimoTotal, venda.IniciadaEm, ClienteId: Cliente);
        var reidratada = Venda.Restaurar(estado, [], [], cascosEmprestados: [new CascoEmprestado(Guid.NewGuid(), null, Garrafa.Id, 2, 0m)]);

        Assert.Equal([new ResumoVasilhame(Garrafa.Id, 0m, 0m, 2m, Cliente)], reidratada.ResumoVasilhames());
    }

    [Fact]
    public void Emprestimo_sem_item_da_venda_reidratada_com_os_cheios_sai_dos_trazidos_e_nao_conta_duas_vezes()
    {
        // A venda reidratada da nuvem: os cheios voltam pelos itens e os 2 emprestados sem o item (o payload não liga o
        // casco ao cheio). Sem repartir o empréstimo, os 2 contariam nos trazidos (6 devolvidos) e nos emprestados.
        var (venda, cerveja) = SeisCervejasDoCliente();
        var estado = new EstadoVenda(
            venda.Id, venda.Numero, venda.NumeroExibicao, venda.LojaId, venda.CaixaId, venda.NumeroCaixa, venda.TerminalId, venda.SessaoCaixaId,
            venda.Modo, venda.Status, venda.StatusFiscal, venda.OperadorId, venda.TipoPreco, venda.DescontoTotal, venda.DescontoTotalPct,
            venda.AcrescimoTotal, venda.IniciadaEm, ClienteId: Cliente);
        var reidratada = Venda.Restaurar(estado, venda.Itens, venda.Pagamentos,
            cascosEmprestados: [new CascoEmprestado(Guid.NewGuid(), null, Garrafa.Id, 2, 0m)]);
        reidratada.RegistrarProdutos([.. venda.Snapshots.Select(s => s.Value)], null, Agora);

        Assert.Equal(new SituacaoCascos(6m, 0m, 4m, 2m), reidratada.Cascos(cerveja.Sequencia));
        Assert.Equal([new ResumoVasilhame(Garrafa.Id, 4m, 0m, 2m, Cliente)], reidratada.ResumoVasilhames());
        Assert.Equal(4m, Assert.Single(reidratada.VaziosTrazidos()).Devolvidos);

        // O que não cabe nos cheios do casco (mais emprestados que os devidos não cobrados) entra pelo casco, sem trazidos.
        var aMais = Venda.Restaurar(estado, venda.Itens, venda.Pagamentos,
            cascosEmprestados: [new CascoEmprestado(Guid.NewGuid(), null, Garrafa.Id, 8, 0m)]);
        aMais.RegistrarProdutos([.. venda.Snapshots.Select(s => s.Value)], null, Agora);
        Assert.Equal([new ResumoVasilhame(Garrafa.Id, 0m, 0m, 8m, Cliente)], aMais.ResumoVasilhames());
        Assert.Empty(aMais.VaziosTrazidos());
    }

    [Fact]
    public void Desconto_de_cascos_do_casco_emprestado_na_mesma_venda_e_recusado()
    {
        var (venda, cerveja) = SeisCervejasDoCliente();
        venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, Garrafa, Agora, emprestados: 2);

        // A trava da C11c também no sentido do empréstimo: descontar vazios e emprestar o mesmo casco na mesma venda.
        var erro = Assert.Throws<RegraNegocioException>(() => venda.DescontarCascos(Garrafa, 2, Agora));
        Assert.Contains("emprestado(s) em comodato", erro.Message);
        Assert.Empty(venda.CascosDescontados);
        Assert.Equal([new ResumoVasilhame(Garrafa.Id, 4m, 0m, 2m, Cliente)], venda.ResumoVasilhames());

        // Os vazios trazidos abatem o empréstimo no item; aí não há mais emprestado e o desconto passa.
        venda.RegistrarCascosTrazidos(cerveja.Sequencia, 6m, Garrafa, Agora);
        Assert.NotNull(venda.DescontarCascos(Garrafa, 2, Agora));
        venda.RemoverCliente(Agora);
        Assert.Equal(0, venda.TotalEmprestados);
    }

    [Fact]
    public void Operacao_recusada_devolve_o_emprestimo_anterior()
    {
        var (venda, cerveja) = SeisCervejasDoCliente();
        venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, Garrafa, Agora, emprestados: 2);
        venda.IniciarPagamento();
        venda.LancarPagamento(Dinheiro, 10m, Agora);
        venda.VoltarParaItens();

        // Com pagamento lançado, reduzir os cobrados (emprestar mais) é recusado e nada muda.
        var cobrado = venda.RegistrarCascosTrazidos(cerveja.Sequencia, 2m, Garrafa, Agora, emprestados: 2)!;
        Assert.Equal(2m, cobrado.Quantidade);
        Assert.Throws<RegraNegocioException>(() => venda.RegistrarCascosTrazidos(cerveja.Sequencia, 2m, Garrafa, Agora, emprestados: 4));
        Assert.Equal((2, 2m), (venda.TotalEmprestados, cobrado.Quantidade));
        Assert.False(cobrado.Cancelado);
    }
}
