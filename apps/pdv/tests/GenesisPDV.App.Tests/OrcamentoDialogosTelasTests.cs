using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// Os diálogos na importação do orçamento (F3-B74; PDV 24.1; README do PDV › decisão 145), só pelo teclado: o item que pede
/// complemento obrigatório, lote ou peso abre o diálogo da leitura normal, um por vez na ordem do orçamento, e só o preço
/// do orçamento fica (o adicional do complemento por cima, o peso vezes o preço por quilo do orçamento); o Esc deixa aquele
/// item de fora com o aviso e os outros seguem, com a parcela do desconto do orçamento na proporção do que entrou; sem
/// nenhum item, a venda sai do orçamento e a reserva é solta; a finalização leva as linhas na ordem, cada uma com o item do
/// orçamento, e o <c>orcamento.convertido</c> logo depois. Também a venda que fica sem item do orçamento pelo F4 (solta a
/// reserva) e a suspensa recuperada (renova a reserva; recusada, oferece tirar o orçamento; sem internet, o aviso).
/// Orçamento, produtos e valores inventados.
/// </summary>
public class OrcamentoDialogosTelasTests
{
    private static readonly Guid Porcao = Guid.Parse("019a0001-0000-7000-8000-000000000740");
    private static readonly Guid Iogurte = Guid.Parse("019a0001-0000-7000-8000-000000000741");
    private static readonly Guid Queijo = Guid.Parse("019a0001-0000-7000-8000-000000000742");
    private static readonly Guid PorcaoCasa = Guid.Parse("019a0001-0000-7000-8000-000000000743");
    private static readonly Guid Generico = Guid.Parse("019a0001-0000-7000-8000-000000000744");
    private static readonly Guid KitChurrasco = CatalogoDemonstracao.Produto(510);
    private static readonly Guid ComboWhisky = CatalogoDemonstracao.Produto(500);
    private static readonly Guid Gelo = CatalogoDemonstracao.Produto(44);
    private static readonly Guid Cerveja600 = CatalogoDemonstracao.Produto(600);
    private static readonly Guid Molhos = Guid.Parse("019a0013-0000-7000-8000-000000000740");
    private static readonly Guid MolhosCasa = Guid.Parse("019a0013-0000-7000-8000-000000000741");
    private static readonly Guid Estoque = Guid.Parse("019a0007-0000-7000-8000-000000000740");
    private static readonly Guid Vendavel = Guid.Parse("019a0007-0000-7000-8000-000000000741");
    private static readonly Guid LoteB = Guid.Parse("019a0008-0000-7000-8000-000000000740");
    private static readonly Guid Un = Guid.Parse("019a0006-0000-7000-8000-000000000001");
    private static readonly Guid Kg = Guid.Parse("019a0006-0000-7000-8000-000000000002");
    private static readonly string Reserva = $"sync/consultas/orcamentos/{OrcamentoCaixaTelasTests.Orcamento:D}/reservar";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    /// <summary>
    /// A "PORÇÃO DE FRITAS" (25,00; Molhos obrigatório, de 1 a 2: "Rosé" e "Cheddar extra" +4,50), o "IOGURTE NATURAL 170G"
    /// (3,50, "Solicita Lote PDV", o lote L-B com saldo 10), o "QUEIJO COALHO KG" (39,90 o quilo, pesável), a "PORÇÃO DA
    /// CASA" (genérica, sem preço no cadastro; Molhos obrigatório, de 1 a 1: "Rosé" e "Cheddar extra" +4,50) e o "PRODUTO
    /// GENÉRICO" (sem preço no cadastro).
    /// </summary>
    private static async Task CadastrarAsync(AmbienteUi pdv)
    {
        var hoje = Servico(pdv).Hoje;
        var agora = DateTimeOffset.UtcNow;
        ProdutoComplementoRegistro Opcao(int n, string descricao, decimal adicional, Guid? grupo = null) => new()
        {
            Id = Guid.Parse($"019a0014-0000-7000-8000-{740 + n:000000000000}"),
            GrupoId = grupo ?? Molhos,
            Descricao = descricao,
            PrecoAdicional = adicional,
            QuantidadeBaixa = 1m,
            Ordem = n,
            Ativo = true,
        };
        LinhaEspelho[] linhas =
        [
            new LojaRegistro { Id = CatalogoDemonstracao.LojaDemonstracao, Codigo = 1, Nome = "Loja demonstração", EstoqueId = Estoque },
            new TipoEstoqueRegistro { Id = Vendavel, Nome = "Disponível", Vendavel = true, Padrao = true, Ativo = true },
            new ProdutoRegistro
            {
                Id = Porcao, Codigo = 740, CodigoInterno = "0740", Nome = "PORÇÃO DE FRITAS", UnidadeId = Un, PrecoVenda = 25.00m, Tipo = "com_complementos",
            },
            new ProdutoGrupoComplementosRegistro { Id = Molhos, ProdutoId = Porcao, Nome = "Molhos", Minimo = 1, Maximo = 2, Obrigatorio = true, Ordem = 1 },
            Opcao(1, "Rosé", 0m),
            Opcao(2, "Cheddar extra", 4.50m),
            new ProdutoRegistro
            {
                Id = Iogurte, Codigo = 741, CodigoInterno = "0741", Nome = "IOGURTE NATURAL 170G", UnidadeId = Un, PrecoVenda = 3.50m, SolicitaLotePdv = true,
            },
            new ProdutoLoteRegistro { Id = LoteB, ProdutoId = Iogurte, Lote = "L-B", Validade = hoje.AddDays(5), Ativo = true },
            new ProdutoRegistro
            {
                Id = PorcaoCasa, Codigo = 743, CodigoInterno = "0743", Nome = "PORÇÃO DA CASA", UnidadeId = Un, PrecoVenda = 0m, Tipo = "com_complementos",
                Generico = true,
            },
            new ProdutoGrupoComplementosRegistro { Id = MolhosCasa, ProdutoId = PorcaoCasa, Nome = "Molhos", Minimo = 1, Maximo = 1, Obrigatorio = true, Ordem = 1 },
            Opcao(11, "Rosé", 0m, MolhosCasa),
            Opcao(12, "Cheddar extra", 4.50m, MolhosCasa),
            new ProdutoRegistro
            {
                Id = Generico, Codigo = 744, CodigoInterno = "0744", Nome = "PRODUTO GENÉRICO", UnidadeId = Un, PrecoVenda = 0m, Generico = true,
            },
            new ProdutoRegistro
            {
                Id = Queijo, Codigo = 742, CodigoInterno = "0742", Nome = "QUEIJO COALHO KG", UnidadeId = Kg, PermiteFracao = true, PrecoVenda = 39.90m,
                BalancaTipo = "peso", BalancaPlu = 742,
            },
        ];
        foreach (var linha in linhas)
        {
            linha.CriadoEm = linha.AtualizadoEm = agora;
            linha.Versao = 1;
        }

        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(linhas, Ct);
        await using var db = Banco(pdv);
        db.Set<SaldoLoteRegistro>().Add(new SaldoLoteRegistro
        {
            Id = Guid.CreateVersion7(),
            EstoqueId = Estoque,
            ProdutoId = Iogurte,
            LoteId = LoteB,
            TipoEstoqueId = Vendavel,
            Quantidade = 10m,
            Versao = 1,
            CriadoEm = agora,
            AtualizadoEm = agora,
        });
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>
    /// O orçamento 321, válido, com R$ 2,00 de desconto no total, na ordem: 2 GELO a 10,00 (R$ 1,00 de desconto no item),
    /// 1 PORÇÃO a 22,00, 2 IOGURTE a 3,00, 0,500 kg de QUEIJO a 36,00 o quilo e 1 CERV ORIGINAL 600ML RET (retornável) a
    /// 9,00 (Σ valor_total 74,00). Com <paramref name="soPorcao"/>, só a porção.
    /// </summary>
    private static Task<Dictionary<Guid, Guid>> GravarOrcamentoAsync(AmbienteUi pdv, bool soPorcao = false) =>
        GravarOrcamentoAsync(pdv, soPorcao
            ? [(Porcao, "PORÇÃO DE FRITAS", "UN", 1m, 22m, 0m)]
            :
            [
                (Gelo, "GELO ESCAMA 5KG", "UN", 2m, 10m, 1m),
                (Porcao, "PORÇÃO DE FRITAS", "UN", 1m, 22m, 0m),
                (Iogurte, "IOGURTE NATURAL 170G", "UN", 2m, 3m, 0m),
                (Queijo, "QUEIJO COALHO KG", "KG", 0.5m, 36m, 0m),
                (Cerveja600, "CERV ORIGINAL 600ML RET", "UN", 1m, 9m, 0m),
            ]);

    /// <summary>O orçamento 321 (R$ 2,00 de desconto no total) com os <paramref name="itens"/>, no lugar do que já existe.</summary>
    private static async Task<Dictionary<Guid, Guid>> GravarOrcamentoAsync(
        AmbienteUi pdv, (Guid Produto, string Descricao, string Unidade, decimal Quantidade, decimal Preco, decimal Desconto)[] itens)
    {
        var agora = DateTimeOffset.UtcNow;
        var hoje = DateOnly.FromDateTime(agora.UtcDateTime);
        await using (var limpar = Banco(pdv))
        {
            await limpar.Set<ItemOrcamentoRegistro>().Where(i => i.OrcamentoId == OrcamentoCaixaTelasTests.Orcamento).ExecuteDeleteAsync(Ct);
            await limpar.Set<OrcamentoRegistro>().Where(o => o.Id == OrcamentoCaixaTelasTests.Orcamento).ExecuteDeleteAsync(Ct);
        }

        var bruto = itens.Sum(i => i.Quantidade * i.Preco);
        var liquido = itens.Sum(i => (i.Quantidade * i.Preco) - i.Desconto);
        await using var db = Banco(pdv);
        db.Add(new OrcamentoRegistro
        {
            Id = OrcamentoCaixaTelasTests.Orcamento,
            Codigo = 321,
            LojaId = CatalogoDemonstracao.LojaDemonstracao,
            Nome = "CLIENTE DE TESTE",
            Data = hoje.AddDays(-1),
            DiasValidade = 7,
            ValidoAte = hoje.AddDays(6),
            DescontoTipo = "valor",
            DescontoValor = 2m,
            SubtotalBruto = bruto,
            Total = liquido - 2m,
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 1,
        });
        var ids = new Dictionary<Guid, Guid>();
        var sequencia = 0;
        foreach (var (produto, descricao, unidade, quantidade, preco, desconto) in itens)
        {
            var id = Guid.CreateVersion7();
            ids[produto] = id;
            db.Add(new ItemOrcamentoRegistro
            {
                Id = id,
                OrcamentoId = OrcamentoCaixaTelasTests.Orcamento,
                Sequencia = ++sequencia,
                ProdutoId = produto,
                Descricao = descricao,
                Unidade = unidade,
                Quantidade = quantidade,
                PrecoUnitario = preco,
                DescontoItem = desconto,
                ValorTotal = (quantidade * preco) - desconto,
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
        }

        await db.SaveChangesAsync(Ct);
        return ids;
    }

    private static async Task<(AmbienteUi Pdv, VendaViewModel Venda, ClienteSyncOrcamentos Nuvem, Dictionary<Guid, Guid> Itens)> IniciarAsync(
        bool soPorcao = false)
    {
        var nuvem = new ClienteSyncOrcamentos();
        var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncOrcamentos.Registrar(nuvem));
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await OrcamentoCaixaTelasTests.ConfigurarAsync(pdv, ChavesConfiguracao.OrcamentoPdv, "true");
        await CadastrarAsync(pdv);
        var itens = await GravarOrcamentoAsync(pdv, soPorcao);
        nuvem.Consultar = _ => OrcamentoCaixaTelasTests.NaNuvem();
        nuvem.Alterar = (_, _) => OrcamentoCaixaTelasTests.Resposta();

        // A MARIA com o peso digitado (o diálogo do peso inclui sem o PIN do supervisor).
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var maria = sessao.Operador!;
        sessao.Operador = maria with
        {
            Permissoes = new HashSet<string>((maria.Permissoes ?? new HashSet<string>()).Append(PermissoesPdv.PesoManual), StringComparer.Ordinal),
        };
        await venda.RecarregarAtalhosAsync();
        return (pdv, venda, nuvem, itens);
    }

    private static async Task<T> DialogoAsync<T>(AmbienteUi pdv, VendaViewModel venda, string descricao)
        where T : DialogoViewModel
    {
        await pdv.EsperarAsync(() => venda.Dialogo is T, descricao);
        return (T)venda.Dialogo!;
    }

    [AvaloniaFact]
    public async Task Complemento_lote_e_pesavel_abrem_o_dialogo_um_por_vez_com_os_precos_do_orcamento_e_a_finalizacao_leva_a_ordem()
    {
        var (pdv, venda, nuvem, itens) = await IniciarAsync();
        using var _ = pdv;
        var servico = Servico(pdv);

        await pdv.EntrarCodigoAsync("orc00321");

        // O GELO entra com o vínculo; a PORÇÃO abre os complementos (o obrigatório), com a linha de status do orçamento.
        var complementos = await DialogoAsync<DialogoComplementosViewModel>(pdv, venda, "complementos da porção");
        Assert.Contains("Orçamento ORC00321: PORÇÃO DE FRITAS pede a escolha", venda.Mensagem, StringComparison.Ordinal);
        Assert.Equal([Gelo], servico.Atual!.ItensAtivos.Select(i => i.ProdutoId));
        Assert.Equal(OrcamentoCaixaTelasTests.Orcamento, servico.Atual!.OrcamentoId);
        await pdv.EsperarFocoAsync("DialogoComplementos");
        pdv.Tecla(Key.D1);
        pdv.Tecla(Key.D2);
        pdv.Tecla(Key.Enter);

        // O IOGURTE abre a lista dos lotes; o QUEIJO, o peso (0,600 kg: acima do orçamento, o preço por quilo dele vale no
        // peso todo).
        var lote = await DialogoAsync<DialogoLoteViewModel>(pdv, venda, "lote do iogurte");
        Assert.NotSame(complementos, venda.Dialogo);
        await pdv.EsperarFocoAsync("CampoLote");
        lote.Texto = "L-B";
        pdv.Tecla(Key.Enter);
        var peso = await DialogoAsync<DialogoPesoViewModel>(pdv, venda, "peso do queijo");
        await pdv.EsperarFocoAsync("CampoPeso");
        peso.Peso = "0,600";
        pdv.Tecla(Key.Enter);

        // A CERVEJA entra direto e, no fim, os "Cascos trazidos" dela.
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        var cascos = Assert.IsType<DialogoCascosViewModel>(venda.Dialogo);
        await cascos.Carregando;
        cascos.Valor = "1";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cascos respondidos");

        var linhas = servico.Atual!.ItensAtivos.Where(i => !i.EhCasco).ToList();
        Assert.Equal([Gelo, Porcao, Iogurte, Queijo, Cerveja600], linhas.Select(i => i.ProdutoId));
        Assert.Equal([1, 2, 3, 4, 5], linhas.Select(i => i.Sequencia));
        Assert.Equal([10m, 26.50m, 3m, 36m, 9m], linhas.Select(i => i.PrecoUnitario));
        Assert.Equal([2m, 1m, 2m, 0.600m, 1m], linhas.Select(i => i.Quantidade));
        Assert.All(linhas, i => Assert.Equal(itens[i.ProdutoId], i.Orcamento!.ItemOrcamentoId));
        Assert.Equal(new LoteItem(LoteB, "L-B", servico.Hoje.AddDays(5)), linhas[2].Lote);
        Assert.True(linhas[3].PesoDigitado);
        // 19,00 + 26,50 + 6,00 + 21,60 + 9,00 − 2,00 (tudo do orçamento entrou: o desconto inteiro).
        Assert.Equal(80.10m, servico.Atual!.Total);
        Assert.Equal(1, nuvem.Alteracoes.Count(a => a.Metodo == HttpMethod.Post && a.Rota == Reserva));

        await OrcamentoCaixaTelasTests.FinalizarEmDinheiroAsync(pdv, venda);
        var eventos = await OrcamentoCaixaTelasTests.EventosAsync(pdv);
        var finalizada = Assert.Single(eventos, e => e.Tipo == "venda.finalizada");
        var convertido = Assert.Single(eventos, e => e.Tipo == "orcamento.convertido");
        Assert.Equal(finalizada.SequenciaTerminal + 1, convertido.SequenciaTerminal);
        var payload = JsonNode.Parse(finalizada.Payload)!["itens_venda"]!.AsArray()
            .Where(l => l!["item_orcamento_id"] is not null)
            .OrderBy(l => l!["sequencia"]!.GetValue<int>())
            .Select(l => Guid.Parse(l!["item_orcamento_id"]!.GetValue<string>()));
        Assert.Equal([itens[Gelo], itens[Porcao], itens[Iogurte], itens[Queijo], itens[Cerveja600]], payload);
    }

    [AvaloniaFact]
    public async Task Esc_no_dialogo_deixa_o_item_de_fora_com_o_aviso_os_outros_seguem_e_o_desconto_fica_na_proporcao()
    {
        var (pdv, venda, _, itens) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);

        await pdv.EntrarCodigoAsync("orc00321");
        await DialogoAsync<DialogoComplementosViewModel>(pdv, venda, "complementos da porção");
        await pdv.EsperarFocoAsync("DialogoComplementos");
        pdv.Tecla(Key.Escape);

        var lote = await DialogoAsync<DialogoLoteViewModel>(pdv, venda, "lote do iogurte");
        await pdv.EsperarFocoAsync("CampoLote");
        lote.Texto = "L-B";
        pdv.Tecla(Key.Enter);
        var peso = await DialogoAsync<DialogoPesoViewModel>(pdv, venda, "peso do queijo");
        await pdv.EsperarFocoAsync("CampoPeso");
        peso.Peso = "0,500";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        var cascos = Assert.IsType<DialogoCascosViewModel>(venda.Dialogo);
        await cascos.Carregando;
        cascos.Valor = "0";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cascos respondidos");

        // A mensagem da importação vem com o aviso do item de fora (a última mensagem é a dos cascos).
        var linhas = servico.Atual!.ItensAtivos.Where(i => !i.EhCasco).ToList();
        Assert.Equal([Gelo, Iogurte, Queijo, Cerveja600], linhas.Select(i => i.ProdutoId));
        Assert.All(linhas, i => Assert.Equal(itens[i.ProdutoId], i.Orcamento!.ItemOrcamentoId));
        // 19,00 + 6,00 + 18,00 + 9,00 = 52,00; o desconto do orçamento na proporção: 2,00 × 52 ÷ 74 = 1,41; e o casco não
        // trazido (2,50), fora do orçamento.
        Assert.Equal(53.09m, servico.Atual!.Total);
    }

    [AvaloniaFact]
    public async Task O_aviso_do_item_de_fora_vem_na_mensagem_da_importacao()
    {
        var (pdv, venda, _, _) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);

        // Pela tela: o Esc na porção e, sem retornável que pergunte cascos antes da mensagem, a mensagem final fica.
        await using (var db = Banco(pdv))
        {
            await db.Set<ItemOrcamentoRegistro>().Where(i => i.ProdutoId == Cerveja600).ExecuteDeleteAsync(Ct);
        }

        await pdv.EntrarCodigoAsync("orc00321");
        await DialogoAsync<DialogoComplementosViewModel>(pdv, venda, "complementos da porção");
        await pdv.EsperarFocoAsync("DialogoComplementos");
        pdv.Tecla(Key.Escape);
        var lote = await DialogoAsync<DialogoLoteViewModel>(pdv, venda, "lote do iogurte");
        await pdv.EsperarFocoAsync("CampoLote");
        pdv.Tecla(Key.Escape);
        var peso = await DialogoAsync<DialogoPesoViewModel>(pdv, venda, "peso do queijo");
        Assert.NotSame(lote, peso);
        await pdv.EsperarFocoAsync("CampoPeso");
        peso.Peso = "0,500";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "importação concluída");

        Assert.StartsWith("Orçamento ORC00321 importado", venda.Mensagem, StringComparison.Ordinal);
        Assert.Contains("PORÇÃO DE FRITAS: diálogo cancelado", venda.Mensagem, StringComparison.Ordinal);
        Assert.Contains("IOGURTE NATURAL 170G: diálogo cancelado", venda.Mensagem, StringComparison.Ordinal);
        Assert.Equal([Gelo, Queijo], servico.Atual!.ItensAtivos.Select(i => i.ProdutoId));
    }

    [AvaloniaFact]
    public async Task Sem_nenhum_item_a_venda_sai_do_orcamento_a_reserva_e_solta_e_a_recusa_diz_o_porque()
    {
        var (pdv, venda, nuvem, _) = await IniciarAsync(soPorcao: true);
        using var __ = pdv;
        var servico = Servico(pdv);

        await pdv.EntrarCodigoAsync("orc00321");
        await DialogoAsync<DialogoComplementosViewModel>(pdv, venda, "complementos da porção");
        await pdv.EsperarFocoAsync("DialogoComplementos");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.MensagemEhErro, "recusa sem item");

        Assert.Contains("nenhum item pode entrar por aqui (PORÇÃO DE FRITAS: diálogo cancelado)", venda.Mensagem, StringComparison.Ordinal);
        Assert.Null(servico.Atual?.Orcamento);
        Assert.Empty(servico.Atual?.ItensAtivos ?? []);
        await pdv.EsperarAsync(() => nuvem.Alteracoes.Contains((HttpMethod.Delete, Reserva)), "DELETE da reserva");

        // O orçamento volta a importar (nada dele ficou preso a esta venda).
        await pdv.EntrarCodigoAsync("orc00321");
        await DialogoAsync<DialogoComplementosViewModel>(pdv, venda, "complementos de novo");
    }

    [AvaloniaFact]
    public async Task F4_no_ultimo_item_do_orcamento_tira_o_vinculo_e_solta_a_reserva_e_sem_internet_so_tira()
    {
        var (pdv, venda, nuvem, _) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);
        await using (var db = Banco(pdv))
        {
            await db.Set<ItemOrcamentoRegistro>().Where(i => i.ProdutoId != Gelo).ExecuteDeleteAsync(Ct);
        }

        await servico.ImportarOrcamentoAsync("321", Ct);
        var gelo = Assert.Single(servico.Atual!.ItensAtivos);
        await servico.CancelarItemAsync(gelo.Sequencia, null, ct: Ct);
        Assert.Null(servico.Atual!.Orcamento);
        Assert.Contains((HttpMethod.Delete, Reserva), nuvem.Alteracoes);

        // Sem internet: a venda sai do orçamento do mesmo jeito (a reserva vence sozinha) e ele importa de novo, com o aviso.
        nuvem.ForaDoAr = true;
        var deNovo = await servico.ImportarOrcamentoAsync("321", Ct);
        Assert.Contains(ServicoVenda.MensagemOrcamentoSemInternet, deNovo.Aviso, StringComparison.Ordinal);
        var segundo = Assert.Single(servico.Atual!.ItensAtivos);
        var deletes = nuvem.Alteracoes.Count(a => a.Metodo == HttpMethod.Delete);
        await servico.CancelarItemAsync(segundo.Sequencia, null, ct: Ct);
        Assert.Null(servico.Atual!.Orcamento);
        Assert.True(nuvem.Alteracoes.Count(a => a.Metodo == HttpMethod.Delete) > deletes);
        Assert.Empty(servico.Atual!.ItensAtivos);
        Assert.Null(venda.Dialogo);
    }

    private static async Task SuspenderERecuperarAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        pdv.Tecla(Key.Space, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Mensagem?.Contains("suspensa", StringComparison.Ordinal) == true, "venda suspensa");
        pdv.Tecla(Key.Space, RawInputModifiers.Control | RawInputModifiers.Shift);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendasSuspensasViewModel, "lista das suspensas");
        pdv.Tecla(Key.Enter);
    }

    [AvaloniaFact]
    public async Task Recuperar_a_suspensa_renova_a_reserva_e_sem_internet_avisa()
    {
        var (pdv, venda, nuvem, _) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);
        await using (var db = Banco(pdv))
        {
            await db.Set<ItemOrcamentoRegistro>().Where(i => i.ProdutoId != Gelo).ExecuteDeleteAsync(Ct);
        }

        await pdv.EntrarCodigoAsync("orc00321");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "orçamento importado");
        await SuspenderERecuperarAsync(pdv, venda);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Mensagem?.Contains("recuperada", StringComparison.Ordinal) == true, "recuperada");
        Assert.Equal(2, nuvem.Alteracoes.Count(a => a.Metodo == HttpMethod.Post && a.Rota == Reserva));
        Assert.DoesNotContain(ServicoVenda.MensagemOrcamentoSemInternet, venda.Mensagem, StringComparison.Ordinal);
        Assert.Equal(OrcamentoCaixaTelasTests.Orcamento, servico.Atual!.OrcamentoId);

        nuvem.ForaDoAr = true;
        await SuspenderERecuperarAsync(pdv, venda);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Mensagem?.Contains("recuperada", StringComparison.Ordinal) == true, "recuperada offline");
        Assert.Contains(ServicoVenda.MensagemOrcamentoSemInternet, venda.Mensagem, StringComparison.Ordinal);
        Assert.Equal(OrcamentoCaixaTelasTests.Orcamento, servico.Atual!.OrcamentoId);
        Assert.Single(servico.Atual!.ItensAtivos);
    }

    [AvaloniaFact]
    public async Task Recuperar_com_a_reserva_recusada_oferece_tirar_o_orcamento_ou_seguir_com_os_precos()
    {
        var (pdv, venda, nuvem, _) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);
        await using (var db = Banco(pdv))
        {
            await db.Set<ItemOrcamentoRegistro>().Where(i => i.ProdutoId != Gelo).ExecuteDeleteAsync(Ct);
        }

        await pdv.EntrarCodigoAsync("orc00321");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "orçamento importado");

        // Outro caixa pegou a reserva enquanto a venda estava suspensa: a pergunta; o Esc segue com os preços.
        nuvem.Consultar = _ => OrcamentoCaixaTelasTests.Resposta(caixaDaReserva: 2, propria: false);
        await SuspenderERecuperarAsync(pdv, venda);
        var pergunta = await DialogoAsync<DialogoConfirmacaoViewModel>(pdv, venda, "pergunta da reserva recusada");
        Assert.Equal("Orçamento ORC00321 na venda recuperada", pergunta.Titulo);
        Assert.Contains("em uso no caixa 2", pergunta.Mensagem, StringComparison.Ordinal);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "seguiu com os preços");
        Assert.Equal(OrcamentoCaixaTelasTests.Orcamento, servico.Atual!.OrcamentoId);
        Assert.Equal(17m, servico.Atual!.Total);

        // De novo, e o Sim tira o orçamento (os itens dele saem cancelados).
        await SuspenderERecuperarAsync(pdv, venda);
        pergunta = await DialogoAsync<DialogoConfirmacaoViewModel>(pdv, venda, "pergunta de novo");
        await pergunta.SimCommand.ExecuteAsync(null);
        await pdv.EsperarAsync(() => venda.Dialogo is null && servico.Atual!.OrcamentoId is null, "orçamento retirado");
        Assert.Equal(VendaViewModel.MensagemOrcamentoRetirado, venda.Mensagem);
        Assert.Empty(servico.Atual!.ItensAtivos);
    }

    [AvaloniaFact]
    public async Task Generico_com_complemento_obrigatorio_no_orcamento_valido_abre_so_os_complementos_e_fica_com_o_preco_dele()
    {
        var (pdv, venda, _, _) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);
        var itens = await GravarOrcamentoAsync(pdv,
            [(PorcaoCasa, "PORÇÃO DA CASA", "UN", 1m, 20m, 0m), (Gelo, "GELO ESCAMA 5KG", "UN", 2m, 10m, 0m)]);

        await pdv.EntrarCodigoAsync("orc00321");
        await DialogoAsync<DialogoComplementosViewModel>(pdv, venda, "complementos da porção da casa");
        await pdv.EsperarFocoAsync("DialogoComplementos");
        pdv.Tecla(Key.D2);
        pdv.Tecla(Key.Enter);

        // Sem o diálogo do preço (o orçamento válido tem o preço): o próximo item segue e a importação acaba.
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Mensagem?.StartsWith("Orçamento ORC00321 importado", StringComparison.Ordinal) == true,
            $"importação concluída ({venda.Mensagem})");
        var linhas = servico.Atual!.ItensAtivos.ToList();
        Assert.Equal([PorcaoCasa, Gelo], linhas.Select(i => i.ProdutoId));
        // 20,00 do orçamento + 4,50 do "Cheddar extra" por cima.
        Assert.Equal([24.50m, 10m], linhas.Select(i => i.PrecoUnitario));
        Assert.Equal(OrigemPreco.Orcamento, linhas[0].OrigemPreco);
        Assert.All(linhas, i => Assert.Equal(itens[i.ProdutoId], i.Orcamento!.ItemOrcamentoId));
        Assert.Equal("Cheddar extra", Assert.Single(linhas[0].Complementos).Descricao);
    }

    [AvaloniaFact]
    public async Task Generico_do_orcamento_valido_entra_direto_com_o_preco_dele()
    {
        var (pdv, _, _, itens) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);
        itens = await GravarOrcamentoAsync(pdv, [(Generico, "PRODUTO GENÉRICO", "UN", 2m, 15m, 0m)]);

        var importado = await servico.ImportarOrcamentoAsync("321", Ct);
        Assert.Null(importado.Importacao);
        var linha = Assert.Single(servico.Atual!.ItensAtivos);
        Assert.Equal((Generico, 15m, 30m, OrigemPreco.Orcamento), (linha.ProdutoId, linha.PrecoUnitario, linha.ValorBruto, linha.OrigemPreco));
        Assert.Equal(itens[Generico], linha.Orcamento!.ItemOrcamentoId);
    }

    [AvaloniaFact]
    public async Task Generico_do_orcamento_vencido_abre_o_dialogo_do_preco_com_o_vinculo()
    {
        var (pdv, venda, nuvem, _) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);
        var itens = await GravarOrcamentoAsync(pdv, [(Generico, "PRODUTO GENÉRICO", "UN", 2m, 15m, 0m)]);
        nuvem.Consultar = _ => OrcamentoCaixaTelasTests.Resposta(vencido: true, versao: 1, caixaDaReserva: null);
        nuvem.Alterar = (_, _) => OrcamentoCaixaTelasTests.Resposta(vencido: true);

        await pdv.EntrarCodigoAsync("orc00321");
        var preco = await DialogoAsync<DialogoPrecoDigitadoViewModel>(pdv, venda, "preço do genérico do vencido");
        Assert.Empty(servico.Atual!.ItensAtivos);
        Assert.Equal(OrcamentoCaixaTelasTests.Orcamento, servico.Atual!.OrcamentoId);
        await pdv.EsperarFocoAsync("CampoDescricaoGenerico");
        preco.Preco = "12,00";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "genérico incluído");

        var linha = Assert.Single(servico.Atual!.ItensAtivos);
        Assert.Equal((12m, 24m, OrigemPreco.Manual), (linha.PrecoUnitario, linha.ValorBruto, linha.OrigemPreco));
        Assert.Equal(itens[Generico], linha.Orcamento!.ItemOrcamentoId);
        Assert.Contains(ServicoVenda.MensagemOrcamentoVencido, venda.Mensagem, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Combo_sem_escolha_entra_direto_e_o_montavel_abre_o_montar_combo_com_o_valor_do_orcamento_e_o_vinculo()
    {
        var (pdv, venda, _, _) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);
        var itens = await GravarOrcamentoAsync(pdv,
            [(KitChurrasco, "KIT CHURRASCO", "UN", 1m, 45m, 0m), (ComboWhisky, "COMBO DE WHISKY 1L", "UN", 1m, 120m, 0m)]);

        // O kit sem alternativas entra pelo mesmo caminho, sem diálogo; o combo com troca abre o Montar combo.
        await pdv.EntrarCodigoAsync("orc00321");
        await DialogoAsync<DialogoMontarComboViewModel>(pdv, venda, "montar o combo do whisky");
        Assert.All(servico.Atual!.ItensAtivos, i => Assert.Equal(itens[KitChurrasco], i.Orcamento!.ItemOrcamentoId));
        Assert.Equal(45m, servico.Atual!.ItensAtivos.Sum(i => i.ValorBruto));
        await pdv.EsperarFocoAsync("DialogoMontarCombo");
        pdv.Tecla(Key.Down);
        pdv.Tecla(Key.Enter);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "combo incluído");

        var linhas = servico.Atual!.ItensAtivos.ToList();
        var doKit = linhas.Where(l => l.Orcamento!.ItemOrcamentoId == itens[KitChurrasco]).ToList();
        var doWhisky = linhas.Where(l => l.Orcamento!.ItemOrcamentoId == itens[ComboWhisky]).ToList();
        Assert.Equal(linhas.Count, doKit.Count + doWhisky.Count);
        Assert.Equal(3, doKit.Count);
        Assert.Equal(3, doWhisky.Count);
        // O valor do orçamento (o cadastro é 49,90 e 129,90) e, no whisky, mais os 2,00 da troca pelo MONSTER.
        Assert.Equal(45m, doKit.Sum(l => l.ValorBruto));
        Assert.Equal(122m, doWhisky.Sum(l => l.ValorBruto));
        Assert.Equal(45m + 122m - 2m, servico.Atual!.Total);
    }

    [AvaloniaFact]
    public async Task Item_recusado_depois_de_um_dialogo_fica_de_fora_com_o_motivo_tambem_o_que_entra_direto()
    {
        var (pdv, _, _, _) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);

        // A importação para no diálogo da PORÇÃO; a venda perde o orçamento antes do próximo (o Ctrl+Del no F9).
        var importado = await servico.ImportarOrcamentoAsync("321", Ct);
        var importacao = importado.Importacao!;
        var dialogo = await servico.SeguirImportacaoAsync(importacao, Ct);
        Assert.Equal(TipoResultadoEntrada.EscolherComplementos, dialogo!.Tipo);
        servico.DesistirDoItemDaImportacao(importacao);
        await servico.RemoverOrcamentoAsync(ct: Ct);

        // O IOGURTE e o QUEIJO (com diálogo) e a CERVEJA (direta) ficam de fora com o motivo, em vez de sumir do aviso.
        Assert.Null(await servico.SeguirImportacaoAsync(importacao, Ct));
        Assert.Equal(
            [
                "PORÇÃO DE FRITAS: diálogo cancelado",
                "IOGURTE NATURAL 170G: a venda não tem mais o orçamento",
                "QUEIJO COALHO KG: a venda não tem mais o orçamento",
                "CERV ORIGINAL 600ML RET: a venda não tem mais o orçamento",
            ],
            importacao.DeFora);
        var final = await servico.ConcluirImportacaoAsync(importacao, Ct);
        Assert.Contains("CERV ORIGINAL 600ML RET: a venda não tem mais o orçamento", final.Aviso, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Recuperar_com_a_reserva_propria_e_a_versao_subida_por_ela_renova_sem_pergunta()
    {
        var (pdv, venda, nuvem, _) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);
        await GravarOrcamentoAsync(pdv, [(Gelo, "GELO ESCAMA 5KG", "UN", 2m, 10m, 1m)]);

        await pdv.EntrarCodigoAsync("orc00321");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "orçamento importado");

        // A reserva da importação subiu a versão na nuvem e o pull ainda não a trouxe: a consulta mostra a reserva deste
        // caixa, na versão acima da do espelho (1). Não é alteração do ERP: renova sem a pergunta.
        nuvem.Consultar = _ => OrcamentoCaixaTelasTests.Resposta();
        await SuspenderERecuperarAsync(pdv, venda);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Mensagem?.Contains("recuperada", StringComparison.Ordinal) == true,
            $"recuperada sem pergunta ({venda.Mensagem})");
        Assert.Equal(2, nuvem.Alteracoes.Count(a => a.Metodo == HttpMethod.Post && a.Rota == Reserva));
        Assert.Equal(OrcamentoCaixaTelasTests.Orcamento, servico.Atual!.OrcamentoId);
    }

    [AvaloniaFact]
    public async Task Recuperar_com_o_orcamento_alterado_no_espelho_depois_da_importacao_pergunta()
    {
        var (pdv, venda, nuvem, itens) = await IniciarAsync();
        using var __ = pdv;
        var servico = Servico(pdv);
        itens = await GravarOrcamentoAsync(pdv, [(Gelo, "GELO ESCAMA 5KG", "UN", 2m, 10m, 1m)]);

        await pdv.EntrarCodigoAsync("orc00321");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "orçamento importado");
        pdv.Tecla(Key.Space, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Mensagem?.Contains("suspensa", StringComparison.Ordinal) == true, "venda suspensa");

        // A reserva venceu, o balcão mudou o preço no ERP e o pull já trouxe o orçamento novo: a nuvem e o espelho estão na
        // mesma versão, sem reserva, e só a conferência com o que a venda importou vê a alteração.
        await using (var db = Banco(pdv))
        {
            await db.Set<ItemOrcamentoRegistro>().Where(i => i.Id == itens[Gelo])
                .ExecuteUpdateAsync(u => u.SetProperty(i => i.PrecoUnitario, 9m).SetProperty(i => i.ValorTotal, 17m).SetProperty(i => i.Versao, 2), Ct);
            await db.Set<OrcamentoRegistro>().Where(o => o.Id == OrcamentoCaixaTelasTests.Orcamento)
                .ExecuteUpdateAsync(u => u.SetProperty(o => o.Versao, 2), Ct);
        }

        nuvem.Consultar = _ => OrcamentoCaixaTelasTests.NaNuvem(versao: 2);
        var posts = nuvem.Alteracoes.Count(a => a.Metodo == HttpMethod.Post && a.Rota == Reserva);
        pdv.Tecla(Key.Space, RawInputModifiers.Control | RawInputModifiers.Shift);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendasSuspensasViewModel, "lista das suspensas");
        pdv.Tecla(Key.Enter);
        var pergunta = await DialogoAsync<DialogoConfirmacaoViewModel>(pdv, venda, "pergunta do orçamento alterado");
        Assert.Contains("Orçamento ORC00321 foi alterado no ERP depois da importação.", pergunta.Mensagem, StringComparison.Ordinal);
        // A recusa vem antes do POST: a reserva não é renovada.
        Assert.Equal(posts, nuvem.Alteracoes.Count(a => a.Metodo == HttpMethod.Post && a.Rota == Reserva));

        // O Esc segue com os preços que estão na venda (os importados).
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "seguiu com os preços");
        Assert.Equal(10m, Assert.Single(servico.Atual!.ItensAtivos).PrecoUnitario);
    }
}
