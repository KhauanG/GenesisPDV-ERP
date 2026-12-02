using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// Vendedor no caixa (PDV 15; Fase 3, F3-B28): as três chaves (<c>pdv.forca_escolha_vendedor</c>,
/// <c>pdv.solicita_vendedor_finalizacao</c>, <c>pdv.atendente_ao_inves_vendedor</c>), a busca da lista, o padrão da venda nova
/// (o operador quando é vendedor) e o <c>DefinirVendedor</c> da venda.
/// </summary>
public class VendedorTests
{
    private static readonly VendedorLocal Joao = new(Guid.Parse("01a18790-0000-7000-8000-000000000001"), 12, "JOÃO DA SILVA");
    private static readonly VendedorLocal Ana = new(Guid.Parse("01a18790-0000-7000-8000-000000000002"), 3, "ANA PAULA");
    private static readonly VendedorLocal Mario = new(Guid.Parse("01a18790-0000-7000-8000-000000000003"), 120, "MÁRIO 12");

    [Fact]
    public void Desligadas_por_padrao_nao_pedem_nada_e_o_rotulo_e_vendedor()
    {
        var c = ConfiguracaoVendedor.Desligada;
        Assert.False(c.ExigeAntesDoPrimeiroItem(null));
        Assert.False(c.PedeNaFinalizacao(null));
        Assert.False(c.Obrigatorio);
        Assert.Equal("Vendedor", c.Rotulo);
    }

    [Fact]
    public void Forca_escolha_exige_o_vendedor_antes_do_primeiro_item_e_na_finalizacao_e_obriga()
    {
        var c = new ConfiguracaoVendedor(ForcaEscolha: true, SolicitaNaFinalizacao: false, Atendente: false);
        Assert.True(c.ExigeAntesDoPrimeiroItem(null));
        Assert.False(c.ExigeAntesDoPrimeiroItem(Joao.Id));
        // A venda que chegou ao F10 sem vendedor (a recuperada de antes da chave) também pede, e o Esc não pula.
        Assert.True(c.PedeNaFinalizacao(null));
        Assert.False(c.PedeNaFinalizacao(Joao.Id));
        Assert.True(c.Obrigatorio);
    }

    [Fact]
    public void Solicita_na_finalizacao_pede_so_no_F10_e_deixa_seguir_sem()
    {
        var c = new ConfiguracaoVendedor(ForcaEscolha: false, SolicitaNaFinalizacao: true, Atendente: false);
        Assert.False(c.ExigeAntesDoPrimeiroItem(null));
        Assert.True(c.PedeNaFinalizacao(null));
        Assert.False(c.PedeNaFinalizacao(Ana.Id));
        Assert.False(c.Obrigatorio);
    }

    [Fact]
    public void Atendente_ao_inves_de_vendedor_troca_so_o_rotulo()
    {
        var c = new ConfiguracaoVendedor(ForcaEscolha: false, SolicitaNaFinalizacao: false, Atendente: true);
        Assert.Equal("Atendente", c.Rotulo);
        Assert.False(c.PedeNaFinalizacao(null));
    }

    [Fact]
    public void Busca_vazia_lista_todos_por_nome_o_codigo_exato_vem_primeiro_e_o_nome_sem_acento()
    {
        VendedorLocal[] todos = [Joao, Ana, Mario];
        Assert.Equal([Ana, Joao, Mario], RegrasVendedor.Filtrar(todos, null));
        Assert.Equal([Ana, Joao, Mario], RegrasVendedor.Filtrar(todos, "   "));
        // "12": o código 12 (JOÃO) primeiro, depois o nome que tem "12" (MÁRIO 12); o código 120 não é o 12.
        Assert.Equal([Joao, Mario], RegrasVendedor.Filtrar(todos, "12"));
        Assert.Equal([Joao], RegrasVendedor.Filtrar(todos, "joao silva"));
        Assert.Equal([Mario], RegrasVendedor.Filtrar(todos, "mario"));
        Assert.Empty(RegrasVendedor.Filtrar(todos, "pedro"));
    }

    [Fact]
    public void Venda_nova_leva_o_escolhido_senao_o_operador_quando_e_vendedor()
    {
        VendedorLocal[] vendedores = [Joao, Ana];
        Assert.Equal(Ana.Id, RegrasVendedor.DaVendaNova(Ana.Id, Joao.Id, vendedores));
        Assert.Equal(Joao.Id, RegrasVendedor.DaVendaNova(null, Joao.Id, vendedores));
        // O operador que não é vendedor (fora da lista): a venda fica sem vendedor (D28: a loja não usa).
        Assert.Null(RegrasVendedor.DaVendaNova(null, Operador, vendedores));
    }

    [Fact]
    public void DefinirVendedor_troca_e_tira_na_venda_aberta_sem_mudar_valores_e_recusa_na_encerrada()
    {
        var venda = Venda.Iniciar(Guid.CreateVersion7(), 9, Contexto, Operador, Agora, Joao.Id);
        Assert.Equal(Joao.Id, venda.VendedorId);
        venda.AdicionarItem(Produto(10m), 1m, "1", Agora);
        var total = venda.Total;

        venda.DefinirVendedor(Ana.Id);
        Assert.Equal(Ana.Id, venda.VendedorId);
        Assert.Equal(total, venda.Total);
        venda.DefinirVendedor(null);
        Assert.Null(venda.VendedorId);

        venda.DefinirVendedor(Ana.Id);
        venda.IniciarPagamento();
        // Na tela de pagamento ainda vale (a venda está aberta).
        venda.DefinirVendedor(Joao.Id);
        venda.LancarPagamento(Dinheiro, 10m, Agora);
        venda.Finalizar(Agora, Guid.CreateVersion7());
        Assert.Throws<RegraNegocioException>(() => venda.DefinirVendedor(Ana.Id));
        Assert.Equal(Joao.Id, venda.VendedorId);
    }

    [Fact]
    public void Vendedor_obrigatorio_diz_o_rotulo_da_loja()
    {
        Assert.Equal("Escolha o atendente antes do primeiro item.", new VendedorObrigatorioException("Atendente").Message);
        Assert.IsAssignableFrom<RegraNegocioException>(new VendedorObrigatorioException("Vendedor"));
    }
}
