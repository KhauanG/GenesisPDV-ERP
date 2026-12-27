using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Tests;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Outbox;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Cliente;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.E2E.Tests;

/// <summary>
/// Ensaio da release R4 (Fase 3, F3-B53; PDV 0.15.0): o PDV desta árvore, sem tela, contra a API desta árvore, que anuncia
/// o <c>venda.finalizada</c> <c>[1, 2, 3]</c>, o <c>vasilhame.movimentado</c> <c>[1, 2]</c> e os tipos novos da onda na v1
/// (<c>troca.registrada</c>, <c>vale.*</c>, <c>pessoa.criada_no_caixa</c>). Depois do handshake o recurso da onda R4 abre, e
/// o caixa junta o que a onda trouxe ao balcão, com a nuvem aplicando tudo sem erro:
/// <list type="number">
/// <item>a lata com o "leve 3 pague 2" ativo (a promoção automática no item), o cliente novo cadastrado pelo F5 › Ins e
/// 2 cascos emprestados a ele (comodato), numa venda paga em dinheiro;</item>
/// <item>a baixa do comodato no F11 › V com o caixa livre (destino <c>baixa_comodato</c>, o <c>vasilhame.movimentado</c>
/// v2): o cliente novo devolve os 2 cascos e 1 a mais, que entra como devolução comum (<c>entrada</c>, na v1);</item>
/// <item>a troca de uma lata dessa venda por vale-troca (o vale impresso com os 4 dígitos);</item>
/// <item>a venda seguinte paga com esse vale (a reserva online) e o resto em dinheiro;</item>
/// <item>a baixa interna "Avarias" de uma lata, com o motivo, e o cancelamento dela pelo F12 com a liberação do gerente
/// (nada sai da gaveta);</item>
/// <item>o crédito de 1 casco em vale-compra no F11 › V (destino <c>vale</c>, F3-B49; também na v2 do vasilhame).</item>
/// </list>
/// Na nuvem: a promoção e o cliente na venda, o comodato no saldo do cliente e a baixa dele (o saldo volta a zero), a troca
/// e o vale (zerado pela venda seguinte), a baixa interna marcada e cancelada, com o estoque de volta, o vale dos cascos
/// com o saldo inteiro, e nenhum evento em erro. O PDV instalado (0.13.0, 0.14.0 e 0.14.1) contra a mesma API é a matriz
/// <c>apps/api/test/e2e-pdv/compatibilidade.sh</c>. A trava da chave <c>pdv.vasilhame_comodato</c> (o ERP recusa ligá-la
/// com caixa ativo abaixo da 0.15.0) fica de fora: o servidor do e2e liga as chaves antes de existir terminal, e quem a
/// cobre é a integração do F3-B12 (<c>apps/api/test/integracao/parametros-pdv.test.ts</c>, "trava dura por versão").
/// </summary>
public sealed class ReleaseR4E2ETests
{
    private static readonly TimeSpan Esvaziar = TimeSpan.FromMinutes(3);

    public static bool Habilitado => EstadoE2E.Habilitado;

    [AvaloniaFact(SkipUnless = nameof(Habilitado), Skip = "Defina GENESIS_E2E_API e GENESIS_E2E_ESTADO (servidor de apps/api/test/e2e-pdv).")]
    public async Task Promocao_cliente_novo_comodato_troca_vale_e_baixa_interna_cancelada_sobem_na_onda_r4_e_a_nuvem_aplica()
    {
        var estado = await EstadoE2E.CarregarAsync(TimeSpan.FromMinutes(3));
        var r4 = estado.R4 ?? throw new InvalidOperationException("O estado do servidor do e2e não tem o catálogo da R4 (servidor.ts antigo?).");
        using var erp = await ErpE2E.EntrarAsync(estado);
        using var pdv = await RoteiroE2E.IniciarAsync(new RedeSimulada());
        var terminal = await RoteiroE2E.AtivarECarregarAsync(pdv, estado, await erp.GerarCodigoAsync(estado.LojaId, estado.Caixas[6]));
        // O operador (perfil Supervisor de caixa) tem a troca, a baixa interna e o cadastro rápido; o cancelamento da venda
        // paga pede o gerente.
        var venda = await pdv.LogarAsync(estado.Operador.Login, estado.Operador.Pin, "100");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var sync = pdv.Servicos.GetRequiredService<IServicoSincronizacao>();
        var fabrica = pdv.Servicos.GetRequiredService<FabricaPdvDb>();

        // 1. O handshake grava o anúncio da onda R4: a v2 continua (D242) e a v3 e os tipos novos entram.
        await RoteiroE2E.EsperarOndaR3Async(pdv, venda);
        await using (var db = fabrica.CreateDbContext())
        {
            var versoes = (await db.EstadoConexao.AsNoTracking().SingleAsync()).VersoesSchemaNuvem;
            Assert.True(GravadorOutbox.RecursoDisponivel(versoes, "venda.finalizada", 2), versoes);
            Assert.True(GravadorOutbox.RecursoDisponivel(versoes, "venda.finalizada", 3), versoes);
            Assert.True(GravadorOutbox.RecursoDisponivel(versoes, "vasilhame.movimentado", 2), versoes);
            foreach (var tipo in new[] { "troca.registrada", "vale.emitido", "vale.utilizado", "vale.cancelado", "pessoa.criada_no_caixa" })
            {
                Assert.True(GravadorOutbox.RecursoDisponivel(versoes, tipo, 1), $"{tipo}: {versoes}");
            }
        }

        // 2. O gerente cadastra no ERP o "leve 3 pague 2" da lata (a chave `pdv.promocoes` já ligada): ela desce ao caixa no
        //    pull, e a lata, 3 de uma vez, entra com a promoção sozinha (3 x 6,00 - 6,00).
        var promocao = Guid.Parse((await erp.CriarAsync("api/promocoes", new
        {
            nome = "E2E R4 LEVE 3 PAGUE 2",
            tipo = "leve_pague",
            parametros = new { leve = 3, pague = 2 },
            lojas = new[] { estado.LojaId },
            ativo = true,
            itens = new[] { new { produtoId = r4.Lata.Id } },
        }))["id"]!.GetValue<string>());
        await RoteiroE2E.EsperarAsync(async () =>
        {
            await using var db = fabrica.CreateDbContext();
            if (await db.Set<PromocaoRegistro>().AnyAsync(p => p.Id == promocao))
            {
                return true;
            }

            sync.SincronizarAgora();
            return false;
        }, "a promoção no caixa", TimeSpan.FromMinutes(2));
        await pdv.EntrarCodigoAsync($"3*{r4.Lata.Ean}");
        await pdv.EsperarAsync(() => servico.Atual is { Itens.Count: 1 } a && a.Itens[0].PromocaoId == promocao,
            $"promoção aplicada ({pdv.Texto("TextoMensagem")})");
        Assert.Equal((18.00m, 6.00m), (servico.Atual!.Itens[0].ValorBruto, servico.Atual.Itens[0].DescontoPromocao));

        // 3. O cliente novo: F5, o CPF de teste e Ins abre o "Novo cliente" com o documento; o nome e Enter.
        pdv.Tecla(Key.F5);
        await pdv.EsperarFocoAsync("CampoDocumentoCliente");
        pdv.Digitar(r4.CpfClienteNovo);
        pdv.Tecla(Key.Insert);
        await pdv.EsperarFocoAsync("CampoNomeNovoCliente");
        var novo = Assert.IsType<DialogoNovoClienteViewModel>(venda.Dialogo);
        pdv.Digitar("Cliente Novo R4");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, $"cliente cadastrado ({novo.Erro})");
        var clienteLocal = servico.Atual!.ClienteId ?? throw new InvalidOperationException("O cliente novo não entrou na venda.");

        // 4. 2 retornáveis: o cliente não trouxe vazios e leva os 2 cascos emprestados (comodato, até o limite: sem supervisor).
        await pdv.EntrarCodigoAsync($"2*{estado.Catalogo.Retornavel.Ean}");
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        var cascos = Assert.IsType<DialogoCascosViewModel>(venda.Dialogo);
        await cascos.Carregando;
        await AmbienteUi.Pausa();
        Assert.True(cascos.ComodatoDisponivel, "o campo Emprestar com a chave ligada e o cliente na venda");
        cascos.Valor = "0";
        cascos.Emprestados = "2";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, $"cascos emprestados ({pdv.Texto("TextoMensagem")})");
        Assert.Equal(2, servico.Atual!.TotalEmprestados);
        var vendaComodato = servico.Atual.Id;
        pdv.Captura("e2e-r4-promocao-cliente-comodato");
        await RoteiroE2E.PagarEmDinheiroAsync(pdv, venda);
        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "venda do comodato enviada", Esvaziar);

        await using (var db = fabrica.CreateDbContext())
        {
            var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.finalizada" && e.AgregadoId == vendaComodato);
            Assert.Equal((3, StatusEventoSaida.Confirmado), (evento.VersaoSchema, evento.Status));
            var cadastro = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "pessoa.criada_no_caixa" && e.AgregadoId == clienteLocal);
            Assert.Equal(StatusEventoSaida.Confirmado, cadastro.Status);
        }

        // Na nuvem: a promoção no item, o cliente novo na venda e os 2 cascos no comodato dele.
        var detalheComodato = await erp.ObterAsync($"api/vendas/{vendaComodato:D}");
        Assert.Equal(("finalizada", "Cliente Novo R4"),
            (detalheComodato["status"]!.GetValue<string>(), detalheComodato["clienteNome"]!.GetValue<string>()));
        var clienteNuvem = Guid.Parse(detalheComodato["clienteId"]!.GetValue<string>());
        var itemPromocao = detalheComodato["itens"]!.AsArray().Select(i => i!).Single(i => i["produtoId"]!.GetValue<string>() == r4.Lata.Id.ToString("D"));
        // O desconto da promoção sai do líquido do item (3 x 6,00 = 18,00 bruto; 12,00 líquido).
        Assert.Equal((18.00m, 12.00m), (RoteiroE2E.Decimal(itemPromocao["valorBruto"]), RoteiroE2E.Decimal(itemPromocao["valorLiquido"])));
        var comodato = await erp.ObterAsync($"api/pessoas/{clienteNuvem:D}/comodato");
        var saldo = Assert.Single(comodato["saldos"]!.AsArray())!;
        Assert.Equal((estado.Catalogo.Casco.Id.ToString("D"), 2m),
            (saldo["produtoId"]!.GetValue<string>(), RoteiroE2E.Decimal(saldo["quantidade"])));

        // 4b. A baixa do comodato (F11 › V, destino `baixa_comodato`; o `vasilhame.movimentado` v2 que a onda anuncia), com o
        //     caixa livre (a devolução avulsa): o cliente novo, ainda pelo id do cadastro rápido deste caixa, devolve os 2
        //     cascos emprestados e 1 a mais, que entra como devolução comum (`entrada`, na v1, sem a pessoa).
        Assert.True(servico.Atual is null, "o caixa livre depois da venda do comodato");
        Assert.True(await servico.BaixaComodatoHabilitadaAsync(), "a baixa do comodato com a chave ligada e o anúncio da R4");
        var baixaComodato = await servico.BaixarComodatoAsync(estado.Catalogo.Casco.Id, 3m, clienteLocal);
        Assert.Equal((2m, 1m), (baixaComodato.Baixados, baixaComodato.Excedente));
        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "baixa do comodato enviada", Esvaziar);
        await using (var db = fabrica.CreateDbContext())
        {
            var movimentos = await db.EventosSaida.AsNoTracking()
                .Where(e => e.Tipo == "vasilhame.movimentado").OrderBy(e => e.SequenciaTerminal).ToListAsync();
            Assert.Equal([(2, StatusEventoSaida.Confirmado), (1, StatusEventoSaida.Confirmado)], movimentos.Select(m => (m.VersaoSchema, m.Status)));
            var deBaixa = JsonNode.Parse(movimentos[0].Payload)!["movimentos_vasilhame"]!;
            Assert.Equal("baixa_comodato", deBaixa["destino"]!.GetValue<string>());
            // O id local (a nuvem o resolve pelo alias do cadastro rápido) ou o definitivo, se o pull já trouxe a pessoa.
            Assert.Contains(Guid.Parse(deBaixa["pessoa_id"]!.GetValue<string>()), new[] { clienteLocal, clienteNuvem });
            var excedente = JsonNode.Parse(movimentos[1].Payload)!["movimentos_vasilhame"]!;
            Assert.Equal("entrada", excedente["destino"]!.GetValue<string>());
            Assert.Null(excedente["pessoa_id"]);
        }

        // Na nuvem: o saldo do cliente volta a zero, com a baixa (a quantidade com o sinal do tipo) no extrato do comodato.
        var depoisDaBaixa = await erp.ObterAsync($"api/pessoas/{clienteNuvem:D}/comodato");
        Assert.Empty(depoisDaBaixa["saldos"]!.AsArray());
        Assert.Contains(depoisDaBaixa["movimentos"]!.AsArray(),
            m => m!["tipo"]!.GetValue<string>() == "baixa" && RoteiroE2E.Decimal(m["quantidade"]) == -2m);

        // 5. A troca de 1 lata da venda por vale-troca: o vale vale o líquido da lata (4,00, com a promoção) e sai impresso
        //    com os 4 dígitos, que só existem ali.
        string numeroComodato;
        await using (var db = fabrica.CreateDbContext())
        {
            numeroComodato = (await db.Vendas.AsNoTracking().SingleAsync(v => v.Id == vendaComodato)).NumeroExibicao;
        }

        var origem = Assert.Single(await servico.LocalizarVendasTrocaAsync(numeroComodato, TestContext.Current.CancellationToken));
        var itemLata = origem.Venda.Itens.First(i => i.ProdutoId == r4.Lata.Id && RegrasTroca.Devolvivel(i) >= 1m);
        var troca = await servico.RegistrarTrocaAsync(
            new PedidoTroca(origem, [RegrasTroca.Escolher(itemLata, 1m, DestinoTroca.Estoque)], ResolucaoTroca.ValeTroca, "Lata amassada na compra", null),
            null);
        Assert.Equal(4.00m, troca.Valor);
        var codigoVale = troca.CodigoVale ?? throw new InvalidOperationException("A troca por vale não emitiu o vale.");
        string digitos;
        await using (var db = fabrica.CreateDbContext())
        {
            var conteudo = await db.FilaImpressao.AsNoTracking().Where(f => f.TipoDocumento == "vale").Select(f => f.Conteudo).SingleAsync();
            var linha = RenderizadorEscPos.Renderizar(conteudo).Single(l => l.StartsWith(LayoutVale.RotuloConferencia, StringComparison.Ordinal));
            digitos = linha[LayoutVale.RotuloConferencia.Length..].Trim();
        }

        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "troca enviada", Esvaziar);

        // 6. A venda seguinte (a lata do e2e, 4,99) paga com o vale (a reserva online, com os dígitos) e o resto em dinheiro.
        await RoteiroE2E.IncluirAsync(pdv, venda, estado.Produto.Ean);
        await servico.IniciarPagamentoAsync();
        var formaVale = Assert.Single(await servico.FormasPagamentoAsync(), f => f.Fluxo == FluxoPagamento.Vale);
        var preparado = await servico.PrepararValeAsync(formaVale, codigoVale, digitos, 4.00m);
        Assert.Equal(4.00m, preparado.Vale.Saldo);
        Assert.Null(await servico.LancarPagamentoAsync(formaVale, 4.00m, vale: preparado));
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(), f => f.TipoForma == "dinheiro");
        var pagaComVale = await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta) ?? throw new InvalidOperationException("A venda com o vale não finalizou.");
        await venda.RecarregarDoBancoAsync();
        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "venda com o vale enviada", Esvaziar);

        // Na nuvem: a troca na venda de origem, o vale da troca zerado pela venda seguinte.
        var trocas = (await erp.ObterAsync($"api/vendas/{vendaComodato:D}"))["trocas"]!.AsArray();
        Assert.Equal(troca.TrocaId.ToString("D"), Assert.Single(trocas)!["id"]!.GetValue<string>());
        var vales = (await erp.ObterAsync($"api/vales?codigo={codigoVale}&situacao=todas"))["itens"]!.AsArray();
        var vale = Assert.Single(vales)!;
        Assert.Equal((4.00m, 0.00m), (RoteiroE2E.Decimal(vale["valorOriginal"]), RoteiroE2E.Decimal(vale["saldo"])));
        var detalheVale = await erp.ObterAsync($"api/vendas/{pagaComVale.Venda.Id:D}");
        Assert.Contains(detalheVale["pagamentos"]!.AsArray(), p => p!["tipoForma"]!.GetValue<string>() == "vale");

        // 7. A baixa interna "Avarias" de 1 lata da promoção, com o motivo (o operador tem a permissão: sem supervisor).
        var lataAntes = (await RoteiroE2E.SaldosAsync(erp, estado, r4.Lata.Id, "CERV R4")).Values.Sum();
        await RoteiroE2E.IncluirAsync(pdv, venda, r4.Lata.Ean!);
        await servico.IniciarPagamentoAsync();
        var avarias = Assert.Single(await servico.FormasPagamentoAsync(), f => f.Id == r4.FormaBaixa.Id);
        Assert.Equal(FluxoPagamento.BaixaInterna, avarias.Fluxo);
        var baixa = await servico.LancarBaixaInternaAsync(avarias, "Lata amassada no estoque");
        await venda.RecarregarDoBancoAsync();
        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "baixa interna enviada", Esvaziar);
        var detalheBaixa = await erp.ObterAsync($"api/vendas/{baixa.Venda.Id:D}");
        Assert.Equal((true, "Lata amassada no estoque"),
            (detalheBaixa["baixaInterna"]!.GetValue<bool>(), detalheBaixa["observacao"]!.GetValue<string>()));
        await RoteiroE2E.EsperarAsync(async () => (await RoteiroE2E.SaldosAsync(erp, estado, r4.Lata.Id, "CERV R4")).Values.Sum() == lataAntes - 1m,
            "a baixa interna tirou a lata do estoque", TimeSpan.FromSeconds(30));

        // 8. O cancelamento da baixa pelo F12 (a venda mais nova), com o gerente: só "Cancelar a baixa", nada sai da gaveta.
        var preparo = await servico.PrepararCancelamentoAsync(baixa.Venda.Id);
        Assert.Equal(EstornoPagamento.CreditoCancelado, Assert.Single(Assert.Single(preparo.Pagamentos).Opcoes).Estorno);
        await RoteiroE2E.CancelarUltimaVendaPagaAsync(pdv, venda, estado.Gerente, "Baixa lançada no produto errado");
        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "cancelamento da baixa enviado", Esvaziar);
        await using (var db = fabrica.CreateDbContext())
        {
            // Nenhum estorno na sessão (a única venda cancelada é a baixa).
            Assert.False(await db.MovimentosCaixa.AnyAsync(m => m.Tipo == TipoMovimentoCaixa.EstornoVenda));
        }

        Assert.Equal("cancelada", (await erp.ObterAsync($"api/vendas/{baixa.Venda.Id:D}"))["status"]!.GetValue<string>());
        await RoteiroE2E.EsperarAsync(async () => (await RoteiroE2E.SaldosAsync(erp, estado, r4.Lata.Id, "CERV R4")).Values.Sum() == lataAntes,
            "o cancelamento devolveu a lata ao estoque", TimeSpan.FromSeconds(30));

        // 9. O crédito de 1 casco em vale (F11 › V, destino `vale`; F3-B49), com o caixa livre: o vale-compra de 2,50 (o preço
        //    do casco, abaixo do teto do desconto dos cascos: sem supervisor) vai no mesmo `vasilhame.movimentado` v2, e a
        //    nuvem dá a entrada do vazio e grava o vale com o saldo inteiro.
        Assert.True(await servico.CascosEmValeDisponivelAsync(), "o destino vale com o caixa livre e o anúncio da R4");
        var credito = await servico.CreditarCascosEmValeAsync(estado.Catalogo.Casco.Id, 1m, null, null, null);
        var valeCascos = credito.Vale ?? throw new InvalidOperationException($"O crédito dos cascos pediu o supervisor: {credito.ExigeLiberacao}");
        Assert.Equal(2.50m, valeCascos.Valor);
        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "crédito dos cascos enviado", Esvaziar);
        await using (var db = fabrica.CreateDbContext())
        {
            var emVale = await db.EventosSaida.AsNoTracking()
                .Where(e => e.Tipo == "vasilhame.movimentado").OrderByDescending(e => e.SequenciaTerminal).FirstAsync();
            Assert.Equal((2, StatusEventoSaida.Confirmado), (emVale.VersaoSchema, emVale.Status));
            Assert.Equal("vale", JsonNode.Parse(emVale.Payload)!["movimentos_vasilhame"]!["destino"]!.GetValue<string>());
        }

        var valeDosCascos = Assert.Single((await erp.ObterAsync($"api/vales?codigo={valeCascos.Codigo}&situacao=todas"))["itens"]!.AsArray())!;
        Assert.Equal((2.50m, 2.50m), (RoteiroE2E.Decimal(valeDosCascos["valorOriginal"]), RoteiroE2E.Decimal(valeDosCascos["saldo"])));

        Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminal:D}/eventos-erro"))["total"]!.GetValue<int>());
        pdv.Captura("e2e-r4-fim");
    }
}
