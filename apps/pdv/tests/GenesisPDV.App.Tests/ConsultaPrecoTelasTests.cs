using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Atalhos;
using GenesisPDV.Core.Precos;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// A consulta de preço (<c>Ctrl+L</c>, PDV 27.1) e a tabela de preços (<c>Ctrl+P</c>, 27.2; D100 = F3-Q30 (A)) no caixa
/// (Fase 3, F3-B26), só pelo teclado, com o catálogo de demonstração: o varejo, o preço da loja, o atacado com a quantidade
/// mínima, as faixas da loja (a da loja sobre a geral), o mix e as embalagens; a consulta não altera a venda em andamento e o
/// <c>Ins</c> inclui; a tabela filtra e imprime só a lista da tela, em 48 colunas, igual à tela, com a confirmação acima de
/// 200 produtos; as duas também sem caixa aberto (na abertura) e no modo utilitário; sem o recurso da onda R3, as teclas
/// bipam (critérios 27.4).
/// </summary>
public class ConsultaPrecoTelasTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static string Valor(ConsultaPrecoViewModel consulta, string rotulo) =>
        consulta.Linhas.Single(l => l.Rotulo == rotulo).Valor;

    private static async Task ConsultarAsync(AmbienteUi pdv, ConsultaPrecoViewModel consulta, string codigo)
    {
        pdv.Digitar(codigo);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => consulta.Codigo.Length == 0 && (consulta.Resultado is not null || consulta.Erro is not null), $"consulta {codigo}");
    }

    [AvaloniaFact]
    public async Task Ctrl_L_mostra_os_precos_da_loja_nao_altera_a_venda_e_o_Ins_inclui()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await pdv.EntrarCodigoAsync("0310");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "coca");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var total = servico.Atual!.Total;
        Assert.True(venda.TemAcao(AcoesAtalho.ConsultaPreco));

        pdv.Tecla(Key.L, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoConsultaViewModel, "Ctrl+L");
        var consulta = Assert.IsType<ConsultaPrecoViewModel>(Assert.IsType<DialogoConsultaViewModel>(venda.Dialogo).Conteudo);
        await pdv.EsperarFocoAsync("CampoConsultaPreco");

        // A Brahma: atacado 12+, o mix das latas (modo produto) e o fardo de 12 com preço próprio.
        await ConsultarAsync(pdv, consulta, "7891149103102");
        Assert.Equal("0123 · CERV BRAHMA LT 350ML", consulta.Descricao);
        Assert.Equal("R$ 3,49 / UN", consulta.PrecoPrincipal);
        Assert.Equal("3,49", Valor(consulta, "Varejo"));
        Assert.Equal("3,19 (12+)", Valor(consulta, "Atacado"));
        Assert.Equal("MIX LATAS 350ML (soma do grupo)", Valor(consulta, "Mix"));
        Assert.Equal("FD 12: 37,90", Valor(consulta, "Embalagens"));
        Assert.DoesNotContain(consulta.Linhas, l => l.Rotulo == "Preço da loja");
        pdv.Captura("97-consulta-preco");

        // A água: a faixa geral 6 a 11 e a da loja 12+ (a da loja vale sobre a geral na mesma quantidade).
        await ConsultarAsync(pdv, consulta, "0201");
        Assert.Equal("6 a 11: 2,29; 12+: 1,99", Valor(consulta, "Faixas da loja"));

        // O fardo lido pelo DUN: o preço da embalagem em destaque.
        await ConsultarAsync(pdv, consulta, "17891149103109");
        Assert.Equal("R$ 37,90 / FD 12", consulta.PrecoPrincipal);
        Assert.StartsWith("FD 12: 37,90", Valor(consulta, "Embalagem lida"), StringComparison.Ordinal);

        // O engradado sem preço próprio: 24 × o varejo.
        await ConsultarAsync(pdv, consulta, "17891991015308");
        Assert.Equal("R$ 237,60 / CX 24", consulta.PrecoPrincipal);

        // O código desconhecido e o produto inativo.
        await ConsultarAsync(pdv, consulta, "123456789");
        Assert.Equal("Produto não encontrado: 123456789", consulta.Erro);
        await ConsultarAsync(pdv, consulta, "0999");
        Assert.Contains("inativo", consulta.Aviso, StringComparison.Ordinal);

        // Enter vazio sai; a venda continua como estava.
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "Enter vazio sai");
        Assert.Single(servico.Atual!.Itens);
        Assert.Equal(total, servico.Atual.Total);

        // A Heineken com o preço da loja; o Ins inclui o consultado na venda.
        pdv.Tecla(Key.L, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoConsultaViewModel, "Ctrl+L de novo");
        consulta = (ConsultaPrecoViewModel)((DialogoConsultaViewModel)venda.Dialogo!).Conteudo;
        await pdv.EsperarFocoAsync("CampoConsultaPreco");
        await ConsultarAsync(pdv, consulta, "0088");
        Assert.True(consulta.PodeIncluir);
        pdv.Tecla(Key.Insert);
        await pdv.EsperarAsync(() => venda.Itens.Count == 2, "Ins inclui");
        Assert.Null(venda.Dialogo);
        Assert.Equal("AMENDOIM JAPONÊS 150G", servico.Atual!.Itens[1].Descricao);

        pdv.Tecla(Key.L, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoConsultaViewModel, "Ctrl+L, a loja");
        consulta = (ConsultaPrecoViewModel)((DialogoConsultaViewModel)venda.Dialogo!).Conteudo;
        await pdv.EsperarFocoAsync("CampoConsultaPreco");
        await ConsultarAsync(pdv, consulta, "0124");
        Assert.Equal("6,49", Valor(consulta, "Preço da loja"));
        Assert.Equal("R$ 6,49 / UN", consulta.PrecoPrincipal);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "Esc");
        Assert.Equal(2, servico.Atual!.Itens.Count);
    }

    [AvaloniaFact]
    public async Task Ctrl_L_le_a_etiqueta_de_balanca_e_avisa_o_produto_com_variacoes_que_a_venda_recusa()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var agora = DateTimeOffset.UtcNow;
        Guid un, kg;
        await using (var banco = Banco(pdv))
        {
            un = await banco.UnidadesMedida.Where(u => u.Sigla == "UN").Select(u => u.Id).SingleAsync(Ct);
            kg = await banco.UnidadesMedida.Where(u => u.Sigla == "KG").Select(u => u.Id).SingleAsync(Ct);
        }

        var queijo = Guid.CreateVersion7();
        var camiseta = Guid.CreateVersion7();
        var linhas = new List<LinhaEspelho>
        {
            new ProdutoRegistro
            {
                Id = queijo, Codigo = 7440, CodigoInterno = "7440", Nome = "QUEIJO MINAS PESADO", UnidadeId = kg, PermiteFracao = true,
                PrecoVenda = 39.90m, BalancaTipo = "peso", BalancaPlu = 123,
            },
            new ProdutoRegistro { Id = camiseta, Codigo = 7441, CodigoInterno = "7441", Nome = "CAMISETA GRADE", UnidadeId = un, PrecoVenda = 49.90m, Tipo = "com_variacoes" },
            new ProdutoVariacaoRegistro { Id = Guid.CreateVersion7(), ProdutoId = camiseta, Nome = "P", Ativo = true },
        };
        foreach (var l in linhas)
        {
            l.CriadoEm = l.AtualizadoEm = agora;
            l.Versao = 1;
        }

        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(linhas, Ct);

        pdv.Tecla(Key.L, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoConsultaViewModel, "Ctrl+L");
        var consulta = Assert.IsType<ConsultaPrecoViewModel>(Assert.IsType<DialogoConsultaViewModel>(venda.Dialogo).Conteudo);
        await pdv.EsperarFocoAsync("CampoConsultaPreco");

        // A etiqueta por valor (o layout padrão: prefixo 2, PLU 5, valor 6): o produto do PLU, como no bipe da venda.
        await ConsultarAsync(pdv, consulta, "2001230015909");
        Assert.Null(consulta.Erro);
        Assert.Equal("7440 · QUEIJO MINAS PESADO", consulta.Descricao);
        Assert.Equal("R$ 15,90 · PLU 123 (código 2001230015909)", Valor(consulta, "Etiqueta lida"));
        Assert.Null(consulta.Aviso);
        // O DV errado: a recusa da venda.
        await ConsultarAsync(pdv, consulta, "2001230015905");
        Assert.Equal(Core.Vendas.LeitorEtiqueta.MensagemIlegivel, consulta.Erro);

        // O pai com variação ativa: o preço aparece, com o aviso da recusa da venda (D44).
        await ConsultarAsync(pdv, consulta, "7441");
        Assert.Equal($"{Core.Produtos.GuardaVariacoes.Mensagem}. A venda recusa este código.", consulta.Aviso);

        // A tabela não o lista (a chave da recusa, ligada por padrão).
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "Esc");
        var tabela = await pdv.Servicos.GetRequiredService<ServicoConsultaPrecos>().TabelaAsync(new FiltroTabelaPrecos("camiseta"), Ct);
        Assert.Empty(tabela);
        Assert.Single(await pdv.Servicos.GetRequiredService<ServicoConsultaPrecos>().TabelaAsync(new FiltroTabelaPrecos("queijo minas"), Ct));
    }

    [AvaloniaFact]
    public async Task Ctrl_P_filtra_e_imprime_so_a_lista_da_tela_em_48_colunas_igual_a_tela()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        Assert.True(venda.TemAcao(AcoesAtalho.TabelaPrecos));

        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoConsultaViewModel { Conteudo: TabelaPrecosViewModel { Linhas.Count: > 0 } }, "Ctrl+P");
        var tabela = (TabelaPrecosViewModel)((DialogoConsultaViewModel)venda.Dialogo!).Conteudo;
        Assert.Contains(tabela.Linhas, l => l.Descricao == "CERV BRAHMA LT 350ML");
        // O inativo fica fora; o combo entra (vende).
        Assert.DoesNotContain(tabela.Linhas, l => l.Descricao == "PRODUTO FORA DE LINHA");
        Assert.Contains(tabela.Linhas, l => l.Descricao == "COMBO DE WHISKY 1L");
        Assert.Equal(tabela.Linhas.OrderBy(l => l.Descricao, StringComparer.Ordinal).Select(l => l.Descricao), tabela.Linhas.Select(l => l.Descricao));

        await pdv.EsperarFocoAsync("CampoTextoTabela");
        pdv.Digitar("cerv lt");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => tabela.FiltroAplicado.Length > 0 && !tabela.Carregando, "filtro");
        Assert.Equal(["CERV ANTARCTICA LT 350ML", "CERV BRAHMA LT 350ML", "CERV SKOL LT 350ML"], tabela.Linhas.Select(l => l.Descricao));
        var brahma = tabela.Linhas[1];
        Assert.Equal("3,49", brahma.Varejo);
        Assert.Equal("3,19 (12+)", brahma.Atacado);
        Assert.Equal("FD 12: 37,90", brahma.Embalagens);
        pdv.Captura("98-tabela-precos");

        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => tabela.UltimaImpressao is not null, "impressão");
        Assert.Equal("Tabela de 3 produtos enviada à impressora.", tabela.Aviso);
        var linhas = tabela.UltimaImpressao!.Split('\n').Select(l => l.TrimEnd('\r')).ToList();
        Assert.All(linhas, l => Assert.True(l.Length <= 48, $"linha com {l.Length} colunas: \"{l}\""));
        Assert.Contains("TABELA DE PREÇOS", tabela.UltimaImpressao, StringComparison.Ordinal);
        Assert.Contains("Filtro: texto \"cerv lt\"", tabela.UltimaImpressao, StringComparison.Ordinal);
        // A lista impressa confere com a tela: cada produto da tela, com as mesmas colunas, e nenhum outro.
        foreach (var l in tabela.Linhas)
        {
            Assert.Contains($"{l.Codigo} {l.Descricao}", linhas);
            foreach (var coluna in l.Colunas())
            {
                Assert.Contains(coluna, tabela.UltimaImpressao, StringComparison.Ordinal);
            }
        }

        Assert.DoesNotContain("HEINEKEN", tabela.UltimaImpressao, StringComparison.Ordinal);
        await using (var db = Banco(pdv))
        {
            var trabalho = await db.FilaImpressao.SingleAsync(f => f.TipoDocumento == ServicoConsultaPrecos.DocumentoTabela, Ct);
            Assert.Equal("impresso", trabalho.Status);
        }

        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "Esc");
        Assert.Null(pdv.Servicos.GetRequiredService<ServicoVenda>().Atual);
    }

    [AvaloniaFact]
    public async Task Acima_de_200_produtos_a_impressao_pede_outro_Ctrl_P()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var agora = DateTimeOffset.UtcNow;
        Guid un;
        await using (var banco = Banco(pdv))
        {
            un = await banco.UnidadesMedida.Where(u => u.Sigla == "UN").Select(u => u.Id).SingleAsync(Ct);
        }

        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            Enumerable.Range(0, 201).Select(i => (LinhaEspelho)new ProdutoRegistro
            {
                Id = Guid.CreateVersion7(),
                Codigo = 7000 + i,
                CodigoInterno = $"T{7000 + i}",
                Nome = $"TEMPERO SACHE {i:000}",
                UnidadeId = un,
                PrecoVenda = 1.50m,
                Versao = 1,
                CriadoEm = agora,
                AtualizadoEm = agora,
            }).ToList(),
            Ct);

        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoConsultaViewModel { Conteudo: TabelaPrecosViewModel { Linhas.Count: > 0 } }, "Ctrl+P");
        var tabela = (TabelaPrecosViewModel)((DialogoConsultaViewModel)venda.Dialogo!).Conteudo;
        await pdv.EsperarFocoAsync("CampoTextoTabela");
        pdv.Digitar("tempero");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => tabela.Linhas.Count == 201, "201 temperos");

        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => tabela.Aviso is not null, "confirmação");
        Assert.StartsWith("São 201 produtos: Ctrl+P de novo imprime", tabela.Aviso, StringComparison.Ordinal);
        Assert.Null(tabela.UltimaImpressao);
        // O Esc desfaz só a confirmação; o próximo Ctrl+P pede de novo.
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => tabela.Aviso is null, "Esc desfaz a confirmação");
        Assert.NotNull(venda.Dialogo);
        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => tabela.Aviso is not null, "confirmação de novo");
        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => tabela.UltimaImpressao is not null, "impressão confirmada");
        Assert.Equal("Tabela de 201 produtos enviada à impressora.", tabela.Aviso);

        // Com até 200, imprime direto.
        tabela.Texto = "tempero sache 199";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => tabela.Linhas.Count == 1 && tabela.Aviso is null, "1 tempero");
        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => tabela.Aviso == "Tabela de 1 produto enviada à impressora.", "impressão direta");
        await using var db = Banco(pdv);
        Assert.Equal(2, await db.FilaImpressao.CountAsync(f => f.TipoDocumento == ServicoConsultaPrecos.DocumentoTabela, Ct));
    }

    [AvaloniaFact]
    public async Task Sem_caixa_aberto_a_abertura_consulta_o_preco_e_a_tabela()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        if (pdv.Shell.PaginaAtual is AtivacaoViewModel)
        {
            await pdv.EsperarAsync(() => pdv.Janela.FocusManager?.GetFocusedElement() is not null, "foco no assistente");
            pdv.Tecla(Key.F8);
            await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is LoginViewModel);
        }

        await pdv.EntrarAsync("1", "1234");
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is AberturaCaixaViewModel, "abertura");
        var abertura = (AberturaCaixaViewModel)pdv.Shell.PaginaAtual!;
        await pdv.EsperarFocoAsync("CampoFundo");
        Assert.Equal("[Ctrl+L] Consulta preço   [Ctrl+P] Tabela de preços", abertura.LegendaConsultas);

        pdv.Tecla(Key.L, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => abertura.Consulta is ConsultaPrecoViewModel, "Ctrl+L na abertura");
        var consulta = (ConsultaPrecoViewModel)abertura.Consulta!;
        Assert.False(consulta.PodeIncluir);
        await pdv.EsperarFocoAsync("CampoConsultaPreco");
        await ConsultarAsync(pdv, consulta, "0310");
        Assert.Equal("R$ 9,99 / UN", consulta.PrecoPrincipal);
        // O Ins fora da venda não faz nada; o Esc volta à abertura, com o foco no fundo de troco.
        pdv.Tecla(Key.Insert);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => abertura.Consulta is null, "Esc");
        await pdv.EsperarFocoAsync("CampoFundo");
        Assert.Same(abertura, pdv.Shell.PaginaAtual);

        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => abertura.Consulta is TabelaPrecosViewModel { Linhas.Count: > 0 }, "Ctrl+P na abertura");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => abertura.Consulta is null, "Esc da tabela");
        Assert.Same(abertura, pdv.Shell.PaginaAtual);
        Assert.Null(pdv.Servicos.GetRequiredService<SessaoTerminal>().SessaoCaixa);

        // A abertura segue normal depois das consultas.
        await pdv.AbrirCaixaAsync("0");
    }

    [AvaloniaFact]
    public async Task O_modo_utilitario_consulta_sem_abrir_o_caixa_e_o_Esc_sai()
    {
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: AutenticadorComExtras.Registrar);
        if (pdv.Shell.PaginaAtual is AtivacaoViewModel)
        {
            await pdv.EsperarAsync(() => pdv.Janela.FocusManager?.GetFocusedElement() is not null, "foco no assistente");
            pdv.Tecla(Key.F8);
            await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is LoginViewModel);
        }

        await pdv.EntrarAsync("utilitario", AutenticadorComExtras.PinUtilitario);
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is UtilitarioViewModel, "modo utilitário");
        var utilitario = (UtilitarioViewModel)pdv.Shell.PaginaAtual!;
        Assert.Contains("UTILITARIO (utilitário)", utilitario.Cabecalho, StringComparison.Ordinal);

        await pdv.EsperarAsync(() => pdv.Janela.FocusManager?.GetFocusedElement() is not null, "foco na tela");
        pdv.Tecla(Key.L, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => utilitario.Consulta is ConsultaPrecoViewModel, "Ctrl+L no utilitário");
        var consulta = (ConsultaPrecoViewModel)utilitario.Consulta!;
        await pdv.EsperarFocoAsync("CampoConsultaPreco");
        await ConsultarAsync(pdv, consulta, "0201");
        Assert.Equal("6 a 11: 2,29; 12+: 1,99", Valor(consulta, "Faixas da loja"));
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => utilitario.Consulta is null, "Esc da consulta");

        await pdv.EsperarAsync(() => pdv.Janela.FocusManager?.GetFocusedElement() is not null, "foco de volta");
        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => utilitario.Consulta is TabelaPrecosViewModel { Linhas.Count: > 0 }, "Ctrl+P no utilitário");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => utilitario.Consulta is null, "Esc da tabela");

        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is LoginViewModel, "Esc sai");
        Assert.Null(pdv.Servicos.GetRequiredService<SessaoTerminal>().Operador);
        Assert.Null(pdv.Servicos.GetRequiredService<SessaoTerminal>().SessaoCaixa);
    }

    [AvaloniaFact]
    public async Task Sem_o_recurso_da_onda_o_Ctrl_L_e_o_Ctrl_P_bipam_e_o_utilitario_entra_como_antes()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        await venda.RecarregarAtalhosAsync();
        Assert.False(venda.TemAcao(AcoesAtalho.ConsultaPreco));
        Assert.False(venda.TemAcao(AcoesAtalho.TabelaPrecos));
        var bipes = pdv.Servicos.GetRequiredService<ServicoAtalhos>().Bipes;
        pdv.Tecla(Key.L, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Mensagem?.Contains(VendaViewModel.MensagemAcaoIndisponivel, StringComparison.Ordinal) == true, "bipe do Ctrl+L");
        pdv.Tecla(Key.P, RawInputModifiers.Control);
        await AmbienteUi.Pausa();
        Assert.Null(venda.Dialogo);
        Assert.Equal(bipes + 2, pdv.Servicos.GetRequiredService<ServicoAtalhos>().Bipes);
        Assert.False(UtilitarioViewModel.Entra(new Operador(Guid.Empty, 1, "x", "X", 0m, PdvUtilitario: true,
            Permissoes: new HashSet<string>(StringComparer.Ordinal) { Core.Caixa.PermissoesPdv.Vender })));
    }

    [AvaloniaFact]
    public async Task Os_textos_das_colunas_sao_os_do_core()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        var linhas = await pdv.Servicos.GetRequiredService<ServicoConsultaPrecos>().TabelaAsync(new FiltroTabelaPrecos("agua"), Ct);
        var agua = Assert.Single(linhas);
        Assert.Equal("6 a 11: 2,29; 12+: 1,99", agua.Faixas);
        Assert.Equal(RegrasConsultaPreco.TextoFaixas(agua.Precos.Faixas), agua.Faixas);
        Assert.Equal(["UN Varejo 2,50", "Faixas 6 a 11: 2,29; 12+: 1,99"], agua.Colunas());
    }
}
