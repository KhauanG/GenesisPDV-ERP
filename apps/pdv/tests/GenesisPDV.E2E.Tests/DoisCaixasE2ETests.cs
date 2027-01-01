using System.Globalization;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using Avalonia.Threading;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.Tests;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Cliente;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace GenesisPDV.E2E.Tests;

/// <summary>
/// O teste com dois caixas do fechamento da Fase 3 (F3-B70): dois PDVs desta árvore, sem tela, cada um com o seu cabo de
/// rede (<see cref="RedeSimulada"/>), contra a API desta árvore, e cada cenário provado no banco da empresa (o PostgreSQL
/// local dos testes, pela conexão que o <c>servidor.ts</c> grava em <c>doisCaixas.conexaoBanco</c>), não só pela tela do
/// ERP. Os seis cenários do plano (<c>docs/planos/fase3-plano.md</c> › F3-B70), em três testes, cada um com o seu par de
/// caixas (os terminais de um teste não se misturam com os de outro):
/// <list type="number">
/// <item>o vale de uma troca no caixa 1 usado no caixa de outra loja, e o mesmo vale usado ao mesmo tempo em dois caixas
/// sem internet (o saldo negativo na nuvem, com o <c>VALE_SALDO_NEGATIVO</c> no Dashboard);</item>
/// <item>o comodato de 2 cascos e a devolução, primeiro em ordem e depois com a ordem inversa entre os caixas (a baixa de
/// um chega à nuvem antes do empréstimo do outro: o saldo negativo, com o <c>VASILHAME_COMODATO_NEGATIVO</c>, que fecha
/// sozinho), e o mesmo CPF cadastrado nos dois caixas e no ERP (uma pessoa só, com os dois apelidos);</item>
/// <item>o orçamento disputado (a reserva recusa o segundo caixa; sem internet, as duas conversões, com o
/// <c>ORCAMENTO_CONVERTIDO_DUAS_VEZES</c>) e a troca de uma venda cancelada no ERP (o outro caixa recusa; o caixa sem
/// internet troca, e a nuvem aplica o vale sem dar de novo a entrada da mercadoria, com o
/// <c>TROCA_DE_VENDA_CANCELADA</c>).</item>
/// </list>
/// A venda do ERP nos relatórios fica com a integração do F3-B57 (<c>apps/api/test/integracao/finalizar-venda-erp.test.ts</c>
/// e os relatórios dela): não há caixa nesse caminho. README do PDV › decisão 151.
/// </summary>
public sealed class DoisCaixasE2ETests
{
    private static readonly TimeSpan Esvaziar = TimeSpan.FromMinutes(3);

    public static bool Habilitado => EstadoE2E.Habilitado;

    [AvaloniaFact(SkipUnless = nameof(Habilitado), Skip = "Defina GENESIS_E2E_API e GENESIS_E2E_ESTADO (servidor de apps/api/test/e2e-pdv).")]
    public async Task Vale_da_troca_usado_em_outra_loja_e_o_mesmo_vale_em_dois_caixas_sem_internet_fica_negativo_com_o_alerta()
    {
        var ct = TestContext.Current.CancellationToken;
        var estado = await EstadoE2E.CarregarAsync(TimeSpan.FromMinutes(3));
        var dois = DoisCaixas(estado);
        var banco = new BancoE2E(dois.ConexaoBanco);
        using var erp = await ErpE2E.EntrarAsync(estado);
        var redeA = new RedeSimulada();
        var redeB = new RedeSimulada();
        using var pdvA = await RoteiroE2E.IniciarAsync(redeA);
        var (vendaA, terminalA) = await AbrirAsync(pdvA, erp, estado, estado.LojaId, estado.Caixas[13]);
        // Um caixa de cada vez no assistente: o teclado vai à janela ativa (o caixa A é ativado de novo a cada passo dele).
        using var pdvB = await RoteiroE2E.IniciarAsync(redeB);
        var (vendaB, terminalB) = await AbrirAsync(pdvB, erp, estado, dois.Loja2.LojaId, dois.Loja2.Caixas[0]);
        var servicoA = pdvA.Servicos.GetRequiredService<ServicoVenda>();
        var servicoB = pdvB.Servicos.GetRequiredService<ServicoVenda>();
        var fabricaA = pdvA.Servicos.GetRequiredService<FabricaPdvDb>();
        var fabricaB = pdvB.Servicos.GetRequiredService<FabricaPdvDb>();
        var produto = estado.Produto.Id;
        var estoque1Antes = await banco.SaldoEstoqueAsync(estado.EstoqueId, produto);
        var estoque2Antes = await banco.SaldoEstoqueAsync(dois.Loja2.EstoqueId, produto);

        // 1. A troca no caixa 1 (loja 1): a venda do produto do e2e em dinheiro, e a troca dele por vale-troca, que sai
        //    impresso com os 4 dígitos. O preço é o que o caixa cobrou (4,99 semeado; 5,49 se o PontaAPontaTests, que muda o
        //    preço no ERP, rodou antes: o xUnit v3 sorteia a ordem das classes a cada rodada).
        await IncluirAsync(pdvA, vendaA, estado.Produto.Ean);
        var preco = servicoA.Atual!.Itens[^1].PrecoUnitario;
        var vendaOrigem = servicoA.Atual!.Id;
        await PagarAsync(pdvA, vendaA);
        await EnviadoAsync(pdvA, "a venda da troca");
        var origem = Assert.Single(await servicoA.LocalizarVendasTrocaAsync(await NumeroAsync(fabricaA, vendaOrigem), ct));
        var item = Assert.Single(origem.Venda.Itens, i => i.ProdutoId == produto);
        var troca = await servicoA.RegistrarTrocaAsync(
            new PedidoTroca(origem, [RegrasTroca.Escolher(item, 1m, DestinoTroca.Estoque)], ResolucaoTroca.ValeTroca, "Produto trocado pelo cliente", null),
            null);
        Assert.Equal(preco, troca.Valor);
        var codigoTroca = troca.CodigoVale ?? throw new InvalidOperationException("A troca por vale não emitiu o vale.");
        var digitosTroca = await DigitosDoValeAsync(fabricaA, codigoTroca);
        await EnviadoAsync(pdvA, "a troca");

        // 2. O vale usado no caixa 01 da loja 2 (online: a reserva na nuvem, com os dígitos), pagando a venda inteira.
        await IncluirAsync(pdvB, vendaB, estado.Produto.Ean);
        var vendaOutraLoja = servicoB.Atual!.Id;
        await PagarComValeAsync(servicoB, vendaB, codigoTroca, digitosTroca, preco, offline: false);
        await EnviadoAsync(pdvB, "a venda com o vale em outra loja");

        // No banco: o vale da troca (loja 1) zerado pela venda da loja 2, a utilização apontando para ela, a troca na loja 1
        // com o vale, a venda na loja 2 paga com o vale, e o estoque: a troca devolveu à loja 1 o que a venda tirou, e a
        // venda da loja 2 tirou do estoque dela.
        var valeTroca = await banco.ValeAsync(codigoTroca);
        Assert.Equal((estado.LojaId, preco, 0.00m), (valeTroca.LojaEmissao, valeTroca.ValorOriginal, valeTroca.Saldo));
        Assert.Equal(vendaOutraLoja, await banco.EscalarAsync<Guid>(
            "select venda_id from movimentos_vale where vale_id = $1 and tipo = 'utilizacao'", valeTroca.Id));
        Assert.Equal((estado.LojaId, valeTroca.Id), await banco.LinhaAsync(
            "select loja_id, vale_id from trocas where id = $1", r => (r.GetGuid(0), r.GetGuid(1)), troca.TrocaId));
        Assert.Equal((dois.Loja2.LojaId, "finalizada"), await banco.LinhaAsync(
            "select loja_id, status from vendas where id = $1", r => (r.GetGuid(0), r.GetString(1)), vendaOutraLoja));
        Assert.Equal(preco, await banco.EscalarAsync<decimal>(
            "select coalesce(sum(valor), 0) from pagamentos_venda where venda_id = $1 and tipo_forma = 'vale'", vendaOutraLoja));
        await RoteiroE2E.EsperarAsync(async () => await banco.SaldoEstoqueAsync(estado.EstoqueId, produto) == estoque1Antes
                                                  && await banco.SaldoEstoqueAsync(dois.Loja2.EstoqueId, produto) == estoque2Antes - 1m,
            "o estoque das duas lojas depois da troca e da venda com o vale", TimeSpan.FromSeconds(60));

        // 3. O mesmo vale em dois caixas sem internet: o vale-compra de 1 casco (2,50, F11 › V no caixa 1) desce ao espelho
        //    do caixa da loja 2; os dois caixas perdem a internet e cada um paga uma venda com ele (o saldo estimado pelo
        //    caixa, com os 4 dígitos) e o resto em dinheiro.
        var credito = await servicoA.CreditarCascosEmValeAsync(estado.Catalogo.Casco.Id, 1m, null, null, null);
        var valeCascos = credito.Vale ?? throw new InvalidOperationException($"O crédito dos cascos pediu o supervisor: {credito.ExigeLiberacao}");
        Assert.Equal(2.50m, valeCascos.Valor);
        var digitosCascos = await DigitosDoValeAsync(fabricaA, valeCascos.Codigo);
        await EnviadoAsync(pdvA, "o crédito dos cascos em vale");
        await NoEspelhoAsync(pdvB, "o vale dos cascos no caixa da loja 2",
            db => db.Set<ValeRegistro>().AnyAsync(v => v.Codigo == valeCascos.Codigo && v.Saldo == 2.50m && v.ConferenciaHash != null, ct));

        redeA.Desligada = true;
        redeB.Desligada = true;
        await RoteiroE2E.EsperarOfflineAsync(pdvA);
        await RoteiroE2E.EsperarOfflineAsync(pdvB);
        await IncluirAsync(pdvA, vendaA, estado.Produto.Ean);
        await PagarComValeAsync(servicoA, vendaA, valeCascos.Codigo, digitosCascos, 2.50m, offline: true);
        await IncluirAsync(pdvB, vendaB, estado.Produto.Ean);
        await PagarComValeAsync(servicoB, vendaB, valeCascos.Codigo, digitosCascos, 2.50m, offline: true);
        pdvB.Captura("e2e-dois-caixas-vale-offline");

        redeA.Desligada = false;
        redeB.Desligada = false;
        await EnviadoAsync(pdvA, "a venda offline do caixa 1 com o vale");
        await EnviadoAsync(pdvB, "a venda offline do caixa da loja 2 com o vale");

        // No banco: as duas utilizações aplicadas (a nuvem não recusa o que o caixa já vendeu), o saldo em -2,50 e o
        // VALE_SALDO_NEGATIVO aberto para o vale; no ERP, o alerta no painel do Dashboard.
        var valeNegativo = await banco.ValeAsync(valeCascos.Codigo);
        Assert.Equal(-2.50m, valeNegativo.Saldo);
        Assert.Equal(2L, await banco.EscalarAsync<long>(
            "select count(*) from movimentos_vale where vale_id = $1 and tipo = 'utilizacao'", valeNegativo.Id));
        Assert.Equal((1L, 0L), await banco.AlertasAsync("VALE_SALDO_NEGATIVO", "vales", valeNegativo.Id));
        await RoteiroE2E.EsperarAsync(async () =>
            (await erp.ObterAsync("api/dashboard?treino=incluir"))["alertasCriticos"]?["porTipo"]?.AsArray()
                .Any(t => t!["tipo"]!.GetValue<string>() == "VALE_SALDO_NEGATIVO") == true,
            "o VALE_SALDO_NEGATIVO no Dashboard", TimeSpan.FromSeconds(90));

        Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminalA:D}/eventos-erro"))["total"]!.GetValue<int>());
        Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminalB:D}/eventos-erro"))["total"]!.GetValue<int>());
    }

    [AvaloniaFact(SkipUnless = nameof(Habilitado), Skip = "Defina GENESIS_E2E_API e GENESIS_E2E_ESTADO (servidor de apps/api/test/e2e-pdv).")]
    public async Task Comodato_com_a_ordem_inversa_entre_os_caixas_e_o_mesmo_cpf_em_dois_caixas_e_no_erp_fecham_na_nuvem()
    {
        var ct = TestContext.Current.CancellationToken;
        var estado = await EstadoE2E.CarregarAsync(TimeSpan.FromMinutes(3));
        var dois = DoisCaixas(estado);
        var banco = new BancoE2E(dois.ConexaoBanco);
        using var erp = await ErpE2E.EntrarAsync(estado);
        var redeA = new RedeSimulada();
        var redeB = new RedeSimulada();
        using var pdvA = await RoteiroE2E.IniciarAsync(redeA);
        var (vendaA, terminalA) = await AbrirAsync(pdvA, erp, estado, estado.LojaId, estado.Caixas[14]);
        // Um caixa de cada vez no assistente: o teclado vai à janela ativa (o caixa A é ativado de novo a cada passo dele).
        using var pdvB = await RoteiroE2E.IniciarAsync(redeB);
        var (vendaB, terminalB) = await AbrirAsync(pdvB, erp, estado, estado.LojaId, estado.Caixas[15]);
        var servicoA = pdvA.Servicos.GetRequiredService<ServicoVenda>();
        var servicoB = pdvB.Servicos.GetRequiredService<ServicoVenda>();
        var casco = estado.Catalogo.Casco.Id;

        // 1. O cliente do comodato, cadastrado no ERP com "Manter no PDV" (desce aos dois caixas).
        var cliente = Guid.Parse((await erp.CriarAsync("api/pessoas", new
        {
            tipo = "PF",
            nome = "CLIENTE COMODATO DOIS CAIXAS",
            categorias = new[] { "cliente" },
            manterNoPdv = true,
        }))["id"]!.GetValue<string>());
        await NoEspelhoAsync(pdvA, "o cliente do comodato no caixa A", db => db.Set<PessoaRegistro>().AnyAsync(p => p.Id == cliente, ct));
        await NoEspelhoAsync(pdvB, "o cliente do comodato no caixa B", db => db.Set<PessoaRegistro>().AnyAsync(p => p.Id == cliente, ct));

        // 2. Em ordem: o caixa A empresta 2 cascos ao cliente (online); o saldo 2 desce ao espelho do caixa B.
        await EmprestarAsync(pdvA, vendaA, servicoA, estado, cliente, 2);
        await EnviadoAsync(pdvA, "o empréstimo dos 2 cascos");
        Assert.Equal(2m, await banco.ComodatoAsync(cliente, casco));
        await NoEspelhoAsync(pdvB, "o saldo de comodato 2 no caixa B",
            db => db.Set<SaldoVasilhamePessoaRegistro>().AnyAsync(s => s.PessoaId == cliente && s.ProdutoVasilhameId == casco && s.Quantidade == 2m, ct));

        // 3. O caixa B perde a internet (o espelho dele fica com o saldo 2). O cliente devolve os 2 cascos no caixa A
        //    (online, F11 › V com o caixa livre): na nuvem, o saldo volta a 0.
        redeB.Desligada = true;
        await RoteiroE2E.EsperarOfflineAsync(pdvB);
        Assert.Equal((2m, 0m), Baixa(await servicoA.BaixarComodatoAsync(casco, 2m, cliente, ct)));
        await EnviadoAsync(pdvA, "a devolução dos 2 cascos no caixa A");
        Assert.Equal(0m, await banco.ComodatoAsync(cliente, casco));

        // 4. A ordem inversa: o caixa A perde a internet e empresta de novo 2 cascos (o evento fica na fila dele); o cliente
        //    devolve esses 2 no caixa B, também sem internet, que os baixa pelo saldo que conhece (o 2 do espelho).
        redeA.Desligada = true;
        await RoteiroE2E.EsperarOfflineAsync(pdvA);
        await EmprestarAsync(pdvA, vendaA, servicoA, estado, cliente, 2);
        Assert.Equal((2m, 0m), Baixa(await servicoB.BaixarComodatoAsync(casco, 2m, cliente, ct)));

        // 5. O caixa B volta primeiro: a baixa chega à nuvem antes do empréstimo, e aplica inteira (comutativo, D202): o saldo
        //    fica em -2, com o VASILHAME_COMODATO_NEGATIVO aberto para o cliente.
        redeB.Desligada = false;
        await EnviadoAsync(pdvB, "a devolução do caixa B");
        Assert.Equal(-2m, await banco.ComodatoAsync(cliente, casco));
        Assert.Equal((1L, 0L), await banco.AlertasAsync("VASILHAME_COMODATO_NEGATIVO", "pessoas", cliente));

        // 6. O caixa A volta: o empréstimo chega, o saldo volta a 0 e o alerta se fecha sozinho.
        redeA.Desligada = false;
        await EnviadoAsync(pdvA, "o empréstimo offline do caixa A");
        Assert.Equal(0m, await banco.ComodatoAsync(cliente, casco));
        Assert.Equal((1L, 1L), await banco.AlertasAsync("VASILHAME_COMODATO_NEGATIVO", "pessoas", cliente));
        Assert.Equal(-4m, await banco.EscalarAsync<decimal>(
            "select coalesce(sum(quantidade), 0) from movimentos_comodato where pessoa_id = $1 and produto_vasilhame_id = $2 and tipo = 'baixa'",
            cliente, casco));

        // 7. O mesmo CPF nos dois caixas e no ERP: os dois caixas sem internet cadastram o cliente pelo F5 › Ins (cada um o
        //    seu id local) e vendem a ele; enquanto isso o ERP cadastra a mesma pessoa, com o mesmo CPF.
        redeA.Desligada = true;
        redeB.Desligada = true;
        await RoteiroE2E.EsperarOfflineAsync(pdvA);
        await RoteiroE2E.EsperarOfflineAsync(pdvB);
        var (vendaCpfA, localA) = await VenderAoClienteNovoAsync(pdvA, vendaA, servicoA, estado, dois.CpfCliente, "CLIENTE CPF CAIXA A");
        var (vendaCpfB, localB) = await VenderAoClienteNovoAsync(pdvB, vendaB, servicoB, estado, dois.CpfCliente, "CLIENTE CPF CAIXA B");
        Assert.NotEqual(localA, localB);
        var doErp = Guid.Parse((await erp.CriarAsync("api/pessoas", new
        {
            tipo = "PF",
            nome = "CLIENTE CPF DO ERP",
            cpfCnpj = dois.CpfCliente,
            categorias = new[] { "cliente" },
        }))["id"]!.GetValue<string>());
        redeA.Desligada = false;
        redeB.Desligada = false;
        await EnviadoAsync(pdvA, "o cadastro e a venda do caixa A");
        await EnviadoAsync(pdvB, "o cadastro e a venda do caixa B");

        // No banco: uma pessoa viva com o CPF (a do ERP), os dois cadastros dos caixas como apelidos dela (mesclada_cpf), e
        // as duas vendas no cliente do ERP.
        Assert.Equal(doErp, await banco.EscalarAsync<Guid>(
            "select id from pessoas where cpf_cnpj = $1 and excluido_em is null", dois.CpfCliente));
        Assert.Equal(1L, await banco.EscalarAsync<long>(
            "select count(*) from pessoas where cpf_cnpj = $1 and excluido_em is null", dois.CpfCliente));
        foreach (var local in new[] { localA, localB })
        {
            Assert.Equal((doErp, "mesclada_cpf"), await banco.LinhaAsync(
                "select pessoa_id, motivo from pessoas_aliases where alias_id = $1 and excluido_em is null",
                r => (r.GetGuid(0), r.GetString(1)), local));
        }

        foreach (var venda in new[] { vendaCpfA, vendaCpfB })
        {
            Assert.Equal(doErp, await banco.EscalarAsync<Guid>("select cliente_id from vendas where id = $1", venda));
        }

        Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminalA:D}/eventos-erro"))["total"]!.GetValue<int>());
        Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminalB:D}/eventos-erro"))["total"]!.GetValue<int>());
    }

    [AvaloniaFact(SkipUnless = nameof(Habilitado), Skip = "Defina GENESIS_E2E_API e GENESIS_E2E_ESTADO (servidor de apps/api/test/e2e-pdv).")]
    public async Task Orcamento_disputado_entre_dois_caixas_e_a_troca_de_venda_cancelada_no_erp_chegam_certos_na_nuvem()
    {
        var ct = TestContext.Current.CancellationToken;
        var estado = await EstadoE2E.CarregarAsync(TimeSpan.FromMinutes(3));
        var dois = DoisCaixas(estado);
        var banco = new BancoE2E(dois.ConexaoBanco);
        using var erp = await ErpE2E.EntrarAsync(estado);
        var redeA = new RedeSimulada();
        var redeB = new RedeSimulada();
        using var pdvA = await RoteiroE2E.IniciarAsync(redeA);
        var (vendaA, terminalA) = await AbrirAsync(pdvA, erp, estado, estado.LojaId, estado.Caixas[16]);
        // Um caixa de cada vez no assistente: o teclado vai à janela ativa (o caixa A é ativado de novo a cada passo dele).
        using var pdvB = await RoteiroE2E.IniciarAsync(redeB);
        var (vendaB, terminalB) = await AbrirAsync(pdvB, erp, estado, estado.LojaId, estado.Caixas[17]);
        var servicoA = pdvA.Servicos.GetRequiredService<ServicoVenda>();
        var servicoB = pdvB.Servicos.GetRequiredService<ServicoVenda>();
        var fabricaA = pdvA.Servicos.GetRequiredService<FabricaPdvDb>();
        var numeroCaixaA = (await erp.TerminalAsync(terminalA))["numeroCaixa"]!.GetValue<int>();
        Assert.True(await servicoA.OrcamentoDisponivelAsync(), "o ORC com a chave ligada e o anúncio da R5");

        // 1. O orçamento disputado, online: o caixa A importa e reserva; o caixa B recusa (em uso no caixa A) sem abrir venda.
        var disputado = await CriarOrcamentoAsync(erp, estado, "ORCAMENTO DISPUTADO DOIS CAIXAS");
        await OrcamentoNosEspelhosAsync(ct, disputado.Id, pdvA, pdvB);
        Ativar(pdvA);
        await pdvA.EntrarCodigoAsync(ServicoVenda.CodigoOrcamento(disputado.Codigo));
        await pdvA.EsperarAsync(() => servicoA.Atual is { Orcamento: { } v } && v.OrcamentoId == disputado.Id && vendaA.Dialogo is null,
            $"orçamento importado no caixa A ({pdvA.Texto("TextoMensagem")})");
        var vendaDisputada = servicoA.Atual!.Id;
        Assert.Equal(numeroCaixaA, (await erp.ObterAsync($"api/orcamentos/{disputado.Id:D}"))["reserva"]?["numeroCaixa"]?.GetValue<int>());
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servicoB.ImportarOrcamentoAsync(ServicoVenda.CodigoOrcamento(disputado.Codigo), ct));
        Assert.Contains($"em uso no caixa {numeroCaixaA}", recusa.Message, StringComparison.Ordinal);
        Assert.Null(servicoB.Atual);
        await PagarAsync(pdvA, vendaA);
        await EnviadoAsync(pdvA, "a venda do orçamento disputado");
        Assert.Equal(("convertido", vendaDisputada), await banco.LinhaAsync(
            "select status, venda_id from orcamentos where id = $1", r => (r.GetString(0), r.GetGuid(1)), disputado.Id));

        // 2. O mesmo orçamento nos dois caixas sem internet: cada um importa (sem a reserva) e vende. O A volta primeiro.
        var semInternet = await CriarOrcamentoAsync(erp, estado, "ORCAMENTO DOIS CAIXAS SEM INTERNET");
        await OrcamentoNosEspelhosAsync(ct, semInternet.Id, pdvA, pdvB);
        redeA.Desligada = true;
        redeB.Desligada = true;
        await RoteiroE2E.EsperarOfflineAsync(pdvA);
        await RoteiroE2E.EsperarOfflineAsync(pdvB);
        var vendaOffA = await ImportarEVenderAsync(pdvA, vendaA, servicoA, semInternet.Codigo, ct);
        var vendaOffB = await ImportarEVenderAsync(pdvB, vendaB, servicoB, semInternet.Codigo, ct);
        redeA.Desligada = false;
        await EnviadoAsync(pdvA, "a venda offline do orçamento no caixa A");
        redeB.Desligada = false;
        await EnviadoAsync(pdvB, "a venda offline do orçamento no caixa B");

        // No banco: as duas vendas aceitas, o orçamento ligado à primeira e o ORCAMENTO_CONVERTIDO_DUAS_VEZES (crítico) na
        // segunda.
        Assert.Equal(("convertido", vendaOffA), await banco.LinhaAsync(
            "select status, venda_id from orcamentos where id = $1", r => (r.GetString(0), r.GetGuid(1)), semInternet.Id));
        foreach (var venda in new[] { vendaOffA, vendaOffB })
        {
            Assert.Equal("finalizada", await banco.EscalarAsync<string>("select status from vendas where id = $1", venda));
        }

        Assert.Equal((1L, 0L), await banco.AlertasAsync("ORCAMENTO_CONVERTIDO_DUAS_VEZES", "vendas", vendaOffB));
        Assert.Equal(0L, await banco.EscalarAsync<long>(
            "select count(*) from alertas where tipo = 'ORCAMENTO_CONVERTIDO_DUAS_VEZES' and registro_id = $1", vendaOffA));

        // 3. A troca de uma venda cancelada no ERP: o caixa A vende (online), fecha o caixa (o ERP só cancela a venda de uma
        //    sessão fechada: o dinheiro já saiu da gaveta), abre a sessão seguinte e perde a internet; o ERP cancela a venda
        //    (o dinheiro devolvido pelo cofre), e o estoque volta.
        var estoqueAntes = await banco.SaldoEstoqueAsync(estado.EstoqueId, estado.Produto.Id);
        await IncluirAsync(pdvA, vendaA, estado.Produto.Ean);
        var preco = servicoA.Atual!.Itens[^1].PrecoUnitario; // o que o caixa cobrou (o PontaAPontaTests muda o preço)
        var vendaCancelada = servicoA.Atual!.Id;
        await PagarAsync(pdvA, vendaA);
        await EnviadoAsync(pdvA, "a venda que o ERP cancela");
        var numeroCancelada = await NumeroAsync(fabricaA, vendaCancelada);
        await RoteiroE2E.EsperarAsync(async () => await banco.SaldoEstoqueAsync(estado.EstoqueId, estado.Produto.Id) == estoqueAntes - 1m,
            "a venda tirou o produto do estoque", TimeSpan.FromSeconds(60));
        Ativar(pdvA);
        await RoteiroE2E.FecharCaixaAsync(pdvA, "100");
        Ativar(pdvA);
        vendaA = await pdvA.LogarAsync(estado.Operador.Login, estado.Operador.Pin, "100");
        await EnviadoAsync(pdvA, "o fechamento da sessão da venda");
        await RoteiroE2E.EsperarAsync(async () => await banco.EscalarAsync<long>(
                "select count(*) from sessoes_caixa where id = (select sessao_caixa_id from vendas where id = $1) and status = 'fechada'", vendaCancelada) == 1,
            "a sessão da venda fechada na nuvem", TimeSpan.FromSeconds(60));
        redeA.Desligada = true;
        await RoteiroE2E.EsperarOfflineAsync(pdvA);
        var cancelada = await erp.CriarAsync($"api/vendas/{vendaCancelada:D}/cancelar", new
        {
            motivo = "Cliente desistiu da compra no balcão",
            formaDevolucao = "dinheiro_cofre",
            confirmarAvisos = true,
        });
        Assert.Equal("cancelada", cancelada["status"]!.GetValue<string>());
        await RoteiroE2E.EsperarAsync(async () => await banco.SaldoEstoqueAsync(estado.EstoqueId, estado.Produto.Id) == estoqueAntes,
            "o cancelamento devolveu o produto ao estoque", TimeSpan.FromSeconds(60));

        // O caixa B, online, acha a venda na nuvem já cancelada e não troca.
        var naNuvem = Assert.Single(await servicoB.LocalizarVendasTrocaAsync(numeroCancelada, ct));
        Assert.True(naNuvem.Venda.Cancelada, "a venda cancelada no ERP, vista pelo outro caixa");
        var itemNuvem = Assert.Single(naNuvem.Venda.Itens, i => i.ProdutoId == estado.Produto.Id);
        var recusaTroca = await Assert.ThrowsAsync<RegraNegocioException>(() => servicoB.RegistrarTrocaAsync(
            new PedidoTroca(naNuvem, [RegrasTroca.Escolher(itemNuvem, 1m, DestinoTroca.Estoque)], ResolucaoTroca.ValeTroca, "Troca da venda cancelada", null),
            null));
        Assert.Contains("cancelada", recusaTroca.Message, StringComparison.Ordinal);

        // O caixa A, sem internet, não sabe do cancelamento e troca por vale; ao voltar, a nuvem aplica a troca (o vale) sem
        // dar de novo a entrada do produto, com o TROCA_DE_VENDA_CANCELADA.
        var local = Assert.Single(await servicoA.LocalizarVendasTrocaAsync(numeroCancelada, ct));
        Assert.False(local.Venda.Cancelada, "o caixa sem internet não sabe do cancelamento");
        var itemLocal = Assert.Single(local.Venda.Itens, i => i.ProdutoId == estado.Produto.Id);
        var troca = await servicoA.RegistrarTrocaAsync(
            new PedidoTroca(local, [RegrasTroca.Escolher(itemLocal, 1m, DestinoTroca.Estoque)], ResolucaoTroca.ValeTroca, "Troca sem internet", null),
            null);
        var codigoVale = troca.CodigoVale ?? throw new InvalidOperationException("A troca por vale não emitiu o vale.");
        redeA.Desligada = false;
        await EnviadoAsync(pdvA, "a troca da venda cancelada");
        Assert.Equal((1L, 0L), await banco.AlertasAsync("TROCA_DE_VENDA_CANCELADA", "trocas", troca.TrocaId));
        var vale = await banco.ValeAsync(codigoVale);
        Assert.Equal((preco, preco), (vale.ValorOriginal, vale.Saldo));
        Assert.Equal(vale.Id, await banco.EscalarAsync<Guid>("select vale_id from trocas where id = $1", troca.TrocaId));
        // Sem pausa: o estoque é gravado na mesma transação do push, que o EnviadoAsync já esperou confirmar.
        Assert.Equal(estoqueAntes, await banco.SaldoEstoqueAsync(estado.EstoqueId, estado.Produto.Id));

        Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminalA:D}/eventos-erro"))["total"]!.GetValue<int>());
        Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminalB:D}/eventos-erro"))["total"]!.GetValue<int>());
    }

    private static DoisCaixasE2E DoisCaixas(EstadoE2E estado) =>
        estado.DoisCaixas ?? throw new InvalidOperationException("O estado do servidor do e2e não tem a loja 2 nem o banco (servidor.ts antigo?).");

    /// <summary>Ativa o caixa, abre a sessão com o operador e espera o anúncio das ondas da Fase 3 (o handshake).</summary>
    private static async Task<(VendaViewModel Venda, Guid Terminal)> AbrirAsync(AmbienteUi pdv, ErpE2E erp, EstadoE2E estado, Guid lojaId, Guid caixaId)
    {
        var terminal = await RoteiroE2E.AtivarECarregarAsync(pdv, estado, await erp.GerarCodigoAsync(lojaId, caixaId));
        var venda = await pdv.LogarAsync(estado.Operador.Login, estado.Operador.Pin, "100");
        await RoteiroE2E.EsperarOndaR3Async(pdv, venda);
        return (venda, terminal);
    }

    /// <summary>A janela do caixa como a ativa (dois caixas na mesma sessão sem tela: o teclado vai à janela ativa).</summary>
    private static void Ativar(AmbienteUi pdv)
    {
        pdv.Janela.Activate();
        Dispatcher.UIThread.RunJobs();
    }

    private static Task IncluirAsync(AmbienteUi pdv, VendaViewModel venda, string codigo)
    {
        Ativar(pdv);
        return RoteiroE2E.IncluirAsync(pdv, venda, codigo);
    }

    private static Task PagarAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        Ativar(pdv);
        return RoteiroE2E.PagarEmDinheiroAsync(pdv, venda);
    }

    private static Task EnviadoAsync(AmbienteUi pdv, string descricao)
    {
        var sync = pdv.Servicos.GetRequiredService<IServicoSincronizacao>();
        return RoteiroE2E.EsperarAsync(() =>
        {
            if (sync.Situacao is { Online: true, Pendentes: 0 })
            {
                return Task.FromResult(true);
            }

            sync.SincronizarAgora();
            return Task.FromResult(false);
        }, $"{descricao} enviada", Esvaziar);
    }

    /// <summary>Espera a condição no espelho do caixa (o pull), pedindo a sincronização a cada volta.</summary>
    private static Task NoEspelhoAsync(AmbienteUi pdv, string descricao, Func<PdvDbContext, Task<bool>> condicao)
    {
        var fabrica = pdv.Servicos.GetRequiredService<FabricaPdvDb>();
        var sync = pdv.Servicos.GetRequiredService<IServicoSincronizacao>();
        return RoteiroE2E.EsperarAsync(async () =>
        {
            await using var db = fabrica.CreateDbContext();
            if (await condicao(db))
            {
                return true;
            }

            sync.SincronizarAgora();
            return false;
        }, descricao, TimeSpan.FromMinutes(2));
    }

    private static async Task<string> NumeroAsync(FabricaPdvDb fabrica, Guid vendaId)
    {
        await using var db = fabrica.CreateDbContext();
        return (await db.Vendas.AsNoTracking().SingleAsync(v => v.Id == vendaId)).NumeroExibicao;
    }

    /// <summary>Os 4 dígitos do vale, que só existem no papel: a linha "Conferência" do vale na fila de impressão do caixa.</summary>
    private static async Task<string> DigitosDoValeAsync(FabricaPdvDb fabrica, string codigo)
    {
        await using var db = fabrica.CreateDbContext();
        var valeId = await db.Set<ValeRegistro>().AsNoTracking().Where(v => v.Codigo == codigo).Select(v => (Guid?)v.Id).SingleOrDefaultAsync();
        var conteudo = await db.FilaImpressao.AsNoTracking()
            .Where(f => f.TipoDocumento == "vale" && (valeId == null || f.ReferenciaId == valeId))
            .OrderByDescending(f => f.CriadoEm).Select(f => f.Conteudo).FirstAsync();
        var linha = RenderizadorEscPos.Renderizar(conteudo).Single(l => l.StartsWith(LayoutVale.RotuloConferencia, StringComparison.Ordinal));
        return linha[LayoutVale.RotuloConferencia.Length..].Trim();
    }

    /// <summary>
    /// A venda em andamento paga com o vale (o valor pedido, até o saldo) e o resto em dinheiro. Online, a reserva na nuvem;
    /// sem internet, o saldo estimado pelo caixa (o espelho), com os mesmos 4 dígitos.
    /// </summary>
    private static async Task PagarComValeAsync(ServicoVenda servico, VendaViewModel venda, string codigo, string digitos, decimal valor, bool offline)
    {
        await servico.IniciarPagamentoAsync();
        var formaVale = Assert.Single(await servico.FormasPagamentoAsync(), f => f.Fluxo == FluxoPagamento.Vale);
        var preparado = await servico.PrepararValeAsync(formaVale, codigo, digitos, valor);
        Assert.Equal((offline, valor), (preparado.Offline, preparado.Valor));
        if (await servico.LancarPagamentoAsync(formaVale, preparado.Valor, vale: preparado) is null)
        {
            var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(), f => f.TipoForma == "dinheiro");
            Assert.NotNull(await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta));
        }

        await venda.RecarregarDoBancoAsync();
        Assert.True(servico.Atual is null, "a venda paga com o vale finalizou");
    }

    /// <summary>
    /// A venda do produto do e2e com 1 retornável para o <paramref name="cliente"/> (escolhido no caixa), sem vazios
    /// trazidos e com <paramref name="emprestados"/> cascos emprestados (comodato, abaixo do limite: sem supervisor).
    /// </summary>
    private static async Task EmprestarAsync(AmbienteUi pdv, VendaViewModel venda, ServicoVenda servico, EstadoE2E estado, Guid cliente, int emprestados)
    {
        await IncluirAsync(pdv, venda, estado.Produto.Ean);
        Ativar(pdv);
        var registro = await servico.ClientePorIdAsync(cliente) ?? throw new InvalidOperationException("O cliente do comodato não está no espelho.");
        await servico.EscolherClienteAsync(registro);
        await pdv.EntrarCodigoAsync($"{emprestados.ToString(CultureInfo.InvariantCulture)}*{estado.Catalogo.Retornavel.Ean}");
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        var cascos = Assert.IsType<DialogoCascosViewModel>(venda.Dialogo);
        await cascos.Carregando;
        await AmbienteUi.Pausa();
        Assert.True(cascos.ComodatoDisponivel, "o campo Emprestar com a chave ligada e o cliente na venda");
        cascos.Valor = "0";
        cascos.Emprestados = emprestados.ToString(CultureInfo.InvariantCulture);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, $"cascos emprestados ({pdv.Texto("TextoMensagem")})");
        Assert.Equal(emprestados, servico.Atual!.TotalEmprestados);
        await PagarAsync(pdv, venda);
    }

    private static (decimal Baixados, decimal Excedente) Baixa(ResultadoBaixaComodato r) => (r.Baixados, r.Excedente);

    /// <summary>
    /// A venda do produto do e2e ao cliente novo do F5 › Ins (o CPF e o nome; o cadastro rápido, com o id local deste caixa),
    /// paga em dinheiro. Devolve a venda e o id local do cliente.
    /// </summary>
    private static async Task<(Guid Venda, Guid Cliente)> VenderAoClienteNovoAsync(
        AmbienteUi pdv, VendaViewModel venda, ServicoVenda servico, EstadoE2E estado, string cpf, string nome)
    {
        await IncluirAsync(pdv, venda, estado.Produto.Ean);
        Ativar(pdv);
        pdv.Tecla(Key.F5);
        await pdv.EsperarFocoAsync("CampoDocumentoCliente");
        pdv.Digitar(cpf);
        pdv.Tecla(Key.Insert);
        await pdv.EsperarFocoAsync("CampoNomeNovoCliente");
        var novo = Assert.IsType<DialogoNovoClienteViewModel>(venda.Dialogo);
        pdv.Digitar(nome);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, $"cliente cadastrado ({novo.Erro})");
        var cliente = servico.Atual!.ClienteId ?? throw new InvalidOperationException("O cliente novo não entrou na venda.");
        var id = servico.Atual.Id;
        await PagarAsync(pdv, venda);
        return (id, cliente);
    }

    /// <summary>O orçamento pelo <c>POST /api/orcamentos</c> do ERP, na loja 1: 6 unidades do produto do e2e, sem desconto.</summary>
    private static async Task<(Guid Id, int Codigo)> CriarOrcamentoAsync(ErpE2E erp, EstadoE2E estado, string nome)
    {
        var hoje = DateOnly.FromDateTime(DateTime.UtcNow.AddHours(-3)).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var criado = await erp.CriarAsync("api/orcamentos", new
        {
            lojaId = estado.LojaId,
            nome,
            data = hoje,
            diasValidade = 7,
            descontoTotal = (object?)null,
            itens = new[] { new { produtoId = estado.Produto.Id, quantidade = "6" } },
        });
        return (Guid.Parse(criado["id"]!.GetValue<string>()), criado["codigo"]!.GetValue<int>());
    }

    private static async Task OrcamentoNosEspelhosAsync(CancellationToken ct, Guid orcamentoId, params AmbienteUi[] pdvs)
    {
        foreach (var pdv in pdvs)
        {
            await NoEspelhoAsync(pdv, "o orçamento no caixa", async db =>
                await db.Set<OrcamentoRegistro>().AnyAsync(o => o.Id == orcamentoId, ct)
                && await db.Set<ItemOrcamentoRegistro>().AnyAsync(i => i.OrcamentoId == orcamentoId, ct));
        }
    }

    /// <summary>Importa o orçamento sem internet (sem a reserva, com o aviso) e paga a venda em dinheiro; devolve a venda.</summary>
    private static async Task<Guid> ImportarEVenderAsync(AmbienteUi pdv, VendaViewModel venda, ServicoVenda servico, int codigo, CancellationToken ct)
    {
        await servico.ImportarOrcamentoAsync(ServicoVenda.CodigoOrcamento(codigo), ct);
        await venda.RecarregarDoBancoAsync();
        var id = servico.Atual!.Id;
        Assert.Equal(6m, servico.Atual.Itens.Sum(i => i.Quantidade));
        await PagarAsync(pdv, venda);
        return id;
    }
}

/// <summary>
/// O banco da empresa do e2e (o PostgreSQL local dos testes, pela conexão do estado do servidor), para o teste com dois
/// caixas conferir o que a nuvem gravou: só leitura, com os parâmetros posicionais do PostgreSQL (<c>$1</c>, <c>$2</c>).
/// </summary>
internal sealed class BancoE2E(string conexao)
{
    public async Task<T> EscalarAsync<T>(string sql, params object[] parametros)
    {
        await using var cx = new NpgsqlConnection(conexao);
        await cx.OpenAsync();
        await using var cmd = Comando(cx, sql, parametros);
        var valor = await cmd.ExecuteScalarAsync();
        return valor is null or DBNull
            ? throw new InvalidOperationException($"Sem resultado: {sql}")
            : (T)Convert.ChangeType(valor, typeof(T), CultureInfo.InvariantCulture);
    }

    public async Task<T> LinhaAsync<T>(string sql, Func<NpgsqlDataReader, T> ler, params object[] parametros)
    {
        await using var cx = new NpgsqlConnection(conexao);
        await cx.OpenAsync();
        await using var cmd = Comando(cx, sql, parametros);
        await using var leitor = await cmd.ExecuteReaderAsync();
        if (!await leitor.ReadAsync())
        {
            throw new InvalidOperationException($"Nenhuma linha: {sql}");
        }

        var linha = ler(leitor);
        return await leitor.ReadAsync() ? throw new InvalidOperationException($"Mais de uma linha: {sql}") : linha;
    }

    /// <summary>A soma do produto no estoque, em todos os tipos de estoque (o produto do e2e pode ficar negativo).</summary>
    public Task<decimal> SaldoEstoqueAsync(Guid estoqueId, Guid produtoId) =>
        EscalarAsync<decimal>("select coalesce(sum(quantidade), 0) from saldos_estoque where estoque_id = $1 and produto_id = $2", estoqueId, produtoId);

    /// <summary>O saldo de comodato do cliente no casco (zero sem a linha).</summary>
    public Task<decimal> ComodatoAsync(Guid pessoaId, Guid cascoId) =>
        EscalarAsync<decimal>(
            "select coalesce(sum(quantidade), 0) from saldos_vasilhame_pessoas where pessoa_id = $1 and produto_vasilhame_id = $2", pessoaId, cascoId);

    /// <summary>Quantos alertas do tipo há para o registro, e quantos deles já se fecharam.</summary>
    public Task<(long Total, long Resolvidos)> AlertasAsync(string tipo, string entidade, Guid registroId) =>
        LinhaAsync("select count(*), count(resolvido_em) from alertas where tipo = $1 and entidade = $2 and registro_id = $3",
            r => (r.GetInt64(0), r.GetInt64(1)), tipo, entidade, registroId);

    public Task<(Guid Id, Guid LojaEmissao, decimal ValorOriginal, decimal Saldo)> ValeAsync(string codigo) =>
        LinhaAsync("select id, loja_emissao_id, valor_original, saldo from vales where codigo = $1",
            r => (r.GetGuid(0), r.GetGuid(1), r.GetDecimal(2), r.GetDecimal(3)), codigo);

    private static NpgsqlCommand Comando(NpgsqlConnection cx, string sql, object[] parametros)
    {
        var cmd = new NpgsqlCommand(sql, cx);
        foreach (var p in parametros)
        {
            cmd.Parameters.Add(new NpgsqlParameter { Value = p });
        }

        return cmd;
    }
}
