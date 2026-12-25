using System.Text.Json.Nodes;
using Avalonia.Controls;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Pessoas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// Comodato no caixa (PDV 10.12 [PDV-2]; Fase 3, F3-B40; D84 = F3-Q13 (B), D209, D210), só pelo teclado, no terminal de
/// demonstração (o recurso da onda sempre disponível): o campo "Emprestar" do diálogo dos cascos só aparece com a chave
/// <c>pdv.vasilhame_comodato</c> ligada e o cliente cadastrado na venda; o empréstimo até o limite por cliente passa sem
/// supervisor, sobe no <c>venda.finalizada</c> v3 com a pessoa e imprime o termo em 2 vias (documento mascarado, código do
/// cliente da nuvem, "Documento não fiscal"); acima do limite (o estimado já conta a venda pendente), o supervisor libera e a
/// liberação <c>comodato</c> sobe; a baixa no F11 › V abate o saldo e o excedente entra como devolução comum. Documentos de
/// teste.
/// </summary>
public class ComodatoTelasTests
{
    private static readonly Guid Cliente = Guid.Parse("019a0010-0000-7000-8000-00000000c0d0");
    private static readonly Guid ConfigComodato = Guid.Parse("019a0007-0000-7000-8000-0000000000c1");
    private static readonly Guid ConfigMaximo = Guid.Parse("019a0007-0000-7000-8000-0000000000c2");
    private static readonly Guid Garrafa600 = Guid.Parse("019a0001-0000-7000-8000-000000000601");
    private static readonly Guid Cerveja600 = Guid.Parse("019a0001-0000-7000-8000-000000000600");

    private static long _versaoConfig;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    /// <summary>A chave da loja (sempre o mesmo id, com a versão subindo, como o pull) e o cliente da nuvem.</summary>
    private static async Task PrepararAsync(AmbienteUi pdv, bool ligada = true)
    {
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = ConfigComodato, Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = ChavesConfiguracao.VasilhameComodato,
                    Valor = ligada ? "true" : "false", CriadoEm = agora, AtualizadoEm = agora, Versao = Interlocked.Increment(ref _versaoConfig),
                },
                new PessoaRegistro
                {
                    Id = Cliente, Codigo = 10, Nome = "JOAO CLIENTE", CpfCnpj = "52998224725", Ativa = true, CriadoEm = agora, AtualizadoEm = agora,
                    Versao = 1,
                },
            ],
            Ct);
    }

    /// <summary>Um item comum, o cliente pelo F5 e os cheios: o diálogo dos cascos abre com o comodato já lido.</summary>
    private static async Task<DialogoCascosViewModel> CervejasDoClienteAsync(AmbienteUi pdv, VendaViewModel venda, int cheios, bool comCliente = true)
    {
        await pdv.EntrarCodigoAsync("0044");
        if (comCliente)
        {
            pdv.Tecla(Key.F5);
            await pdv.EsperarFocoAsync("CampoDocumentoCliente");
            pdv.Digitar("529.982.247-25");
            pdv.Tecla(Key.Enter);
            await pdv.EsperarAsync(() => venda.Dialogo is null, "cliente identificado");
        }

        await pdv.EntrarCodigoAsync($"{cheios}*0600");
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        var cascos = Assert.IsType<DialogoCascosViewModel>(venda.Dialogo);
        await cascos.Carregando;
        await AmbienteUi.Pausa();
        return cascos;
    }

    /// <summary><c>pdv.vasilhame_comodato_max_por_cliente</c> da loja (como o pull).</summary>
    private static Task MaximoAsync(AmbienteUi pdv, int maximo)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = ConfigMaximo, Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao,
                    Chave = ChavesConfiguracao.VasilhameComodatoMaxPorCliente, Valor = maximo.ToString(System.Globalization.CultureInfo.InvariantCulture),
                    CriadoEm = agora, AtualizadoEm = agora, Versao = Interlocked.Increment(ref _versaoConfig),
                },
            ],
            Ct);
    }

    /// <summary>A linha do espelho <c>saldos_vasilhame_pessoas</c> (a nuvem) e o cursor do fluxo <c>pessoas</c>, como o pull.</summary>
    private static async Task SaldoDaNuvemAsync(AmbienteUi pdv, Guid pessoa, int quantidade, long versao, long cursor)
    {
        await using var db = Banco(pdv);
        var agora = DateTimeOffset.UtcNow;
        db.Add(new SaldoVasilhamePessoaRegistro
        {
            Id = Guid.CreateVersion7(),
            PessoaId = pessoa,
            ProdutoVasilhameId = Garrafa600,
            Quantidade = quantidade,
            Versao = versao,
            CriadoEm = agora,
            AtualizadoEm = agora,
        });
        var estado = await db.EstadoSincronizacao.FirstOrDefaultAsync(e => e.Fluxo == "pessoas", Ct);
        if (estado is null)
        {
            estado = new EstadoSincronizacao { Fluxo = "pessoas" };
            db.EstadoSincronizacao.Add(estado);
        }

        estado.Cursor = cursor;
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>O diálogo dos cascos do item cheio aberto de novo (F3 no item).</summary>
    private static async Task<DialogoCascosViewModel> CascosDeNovoAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        venda.AbrirCascosSeNecessario(Servico(pdv).Atual!.Itens.Last(i => i.ProdutoId == Cerveja600 && !i.Cancelado));
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        var cascos = Assert.IsType<DialogoCascosViewModel>(venda.Dialogo);
        await cascos.Carregando;
        await AmbienteUi.Pausa();
        return cascos;
    }

    /// <summary>O supervisor (CARLOS, Master) libera o pedido aberto.</summary>
    private static async Task LiberarAsync(AmbienteUi pdv, VendaViewModel venda, string titulo)
    {
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var pedido = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Contains(titulo, pedido.Titulo);
        pedido.Pedido.Usuario = "2";
        pedido.Pedido.Pin = "4321";
        pedido.Pedido.Motivo = "Cliente antigo da loja";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "empréstimo liberado");
    }

    private static async Task PagarAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Digitar("200");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.CaixaLivre, "venda finalizada");
    }

    [AvaloniaFact]
    public async Task Sem_a_chave_ou_sem_o_cliente_o_dialogo_dos_cascos_e_o_de_antes()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv, ligada: false);

        var cascos = await CervejasDoClienteAsync(pdv, venda, 2);
        Assert.False(cascos.ComodatoDisponivel);
        Assert.False(pdv.Controle<TextBox>("CampoCascosEmprestados").IsEffectivelyVisible);
        Assert.False(await Servico(pdv).ComodatoDisponivelAsync(Ct));
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cascos respondidos");

        // Ligada, mas sem o cliente cadastrado: também não aparece (o comodato fica no nome dele).
        await PrepararAsync(pdv);
        await pdv.Servicos.GetRequiredService<ServicoVenda>().RemoverClienteAsync(Ct);
        await pdv.EntrarCodigoAsync("0600");
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        var semCliente = Assert.IsType<DialogoCascosViewModel>(venda.Dialogo);
        await semCliente.Carregando;
        Assert.False(semCliente.ComodatoDisponivel);
    }

    [AvaloniaFact]
    public async Task Emprestimo_ate_o_limite_sobe_na_v3_com_o_termo_em_duas_vias_e_acima_dele_o_supervisor_libera()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);

        // 6 cheios, o cliente trouxe 4 e leva 2 emprestados: nenhum casco cobrado, sem supervisor (saldo 2 de até 6).
        var cascos = await CervejasDoClienteAsync(pdv, venda, 6);
        Assert.True(cascos.ComodatoDisponivel);
        Assert.True(pdv.Controle<TextBox>("CampoCascosEmprestados").IsEffectivelyVisible);
        Assert.Contains("o cliente tem 0 casco(s)", cascos.ComodatoTexto);
        cascos.Valor = "4";
        cascos.Emprestados = "2";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cascos emprestados");
        Assert.Equal("Cascos devolvidos: 4. 2 casco(s) emprestado(s) ao cliente (o termo sai com o cupom).", pdv.Texto("TextoMensagem"));
        Assert.Equal(2, Servico(pdv).Atual!.TotalEmprestados);
        await PagarAsync(pdv, venda);

        await using (var db = Banco(pdv))
        {
            var evento = await db.EventosSaida.SingleAsync(e => e.Tipo == "venda.finalizada", Ct);
            Assert.Equal(3, evento.VersaoSchema);
            var linha = Assert.Single(JsonNode.Parse(evento.Payload)!["vasilhames"]!.AsArray())!;
            Assert.Equal((4, 0, 2, Cliente.ToString()), (linha["devolvidos"]!.GetValue<int>(), linha["vendidos"]!.GetValue<int>(),
                linha["emprestados"]!.GetValue<int>(), linha["pessoa_id"]!.GetValue<string>()));
            Assert.Equal(1, await db.LogAuditoriaLocal.CountAsync(l => l.Acao == ServicoVenda.AcaoAuditoriaComodato, Ct));
            var termo = await db.FilaImpressao.SingleAsync(f => f.TipoDocumento == "vasilhame_termo", Ct);
            Assert.Equal(LayoutsCaixa.ViasTermoComodato, termo.Vias);
            var texto = RenderizadorEscPos.RenderizarTexto(termo.Conteudo);
            Assert.Equal(2, texto.Split("TERMO DE EMPRÉSTIMO DE VASILHAME").Length - 1);
            Assert.Contains("1ª VIA - CLIENTE", texto);
            Assert.Contains("2ª VIA - LOJA", texto);
            Assert.Contains("Cliente: JOAO CLIENTE", texto);
            Assert.Contains("Código: 10", texto);
            Assert.Contains("CPF/CNPJ: ***.982.247-**", texto);
            Assert.DoesNotContain("52998224725", texto);
            Assert.Contains("2 x GARRAFA 600ML RETORNÁVEL", texto);
            Assert.Equal(2, texto.Split("Documento não fiscal").Length - 1);
        }

        // Outra venda do mesmo cliente: o estimado conta a anterior (pendente); 2 + 5 = 7 passa de 6 e pede o supervisor.
        cascos = await CervejasDoClienteAsync(pdv, venda, 5);
        Assert.Contains("o cliente tem 2 casco(s)", cascos.ComodatoTexto);
        cascos.Valor = "0";
        cascos.Emprestados = "5";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var pedido = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Contains("o cliente fica com 7 em comodato (sem supervisor: até 6)", pedido.Titulo);
        Assert.Empty(Servico(pdv).Atual!.CascosEmprestados);
        pedido.Pedido.Usuario = "2";
        pedido.Pedido.Pin = "4321";
        pedido.Pedido.Motivo = "Cliente antigo da loja";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "empréstimo liberado");
        Assert.Contains("Liberado por CARLOS.", pdv.Texto("TextoMensagem"));
        Assert.Equal((5, (int?)7), (Servico(pdv).Atual!.TotalEmprestados, Servico(pdv).Atual!.ComodatoLiberadoAte));
        await PagarAsync(pdv, venda);

        await using (var db = Banco(pdv))
        {
            var segunda = (await db.EventosSaida.Where(e => e.Tipo == "venda.finalizada").ToListAsync(Ct)).MaxBy(e => e.SequenciaTerminal)!;
            var liberacao = Assert.Single(JsonNode.Parse(segunda.Payload)!["liberacoes"]!.AsArray())!;
            Assert.Equal("comodato", liberacao["acao"]!.GetValue<string>());
            Assert.Equal(2, await db.LogAuditoriaLocal.CountAsync(l => l.Acao == ServicoVenda.AcaoAuditoriaComodato, Ct));
            Assert.Equal(1, await db.LogAuditoriaLocal.CountAsync(l => l.Acao == "liberacao" && l.Localizacao == ServicoVenda.LocalizacaoComodato, Ct));
        }

        Assert.Equal(new Dictionary<Guid, int> { [Garrafa600] = 7 }, await pdv.Servicos.GetRequiredService<ConsultasVendaLocal>().ComodatoEstimadoAsync(Cliente, Ct));
    }

    [AvaloniaFact]
    public async Task Trocar_o_cliente_cobra_os_emprestados_e_a_baixa_no_f11_abate_o_saldo_com_o_excedente_como_devolucao()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var cascos = await CervejasDoClienteAsync(pdv, venda, 3);
        cascos.Valor = "0";
        cascos.Emprestados = "3";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cascos emprestados");

        // D209: tirar o cliente devolve os emprestados a cobrados, com o aviso.
        var total = Servico(pdv).Atual!.Total;
        await Servico(pdv).RemoverClienteAsync(Ct);
        Assert.Empty(Servico(pdv).Atual!.CascosEmprestados);
        Assert.Equal(total + 7.50m, Servico(pdv).Atual!.Total);
        Assert.Contains(Servico(pdv).Atual!.ConsumirAvisos(), a => a.StartsWith("Cliente trocado ou retirado: 3 casco(s)", StringComparison.Ordinal));

        // De volta ao cliente, empresta e paga: o saldo estimado fica 3.
        await pdv.Servicos.GetRequiredService<ServicoVenda>().EscolherClienteAsync(
            (await pdv.Servicos.GetRequiredService<ConsultasVendaLocal>().ClienteAsync(Cliente, Ct))!, Ct);
        venda.AbrirCascosSeNecessario(Servico(pdv).Atual!.Itens.Single(i => i.ProdutoId == Cerveja600 && !i.Cancelado));
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        cascos = Assert.IsType<DialogoCascosViewModel>(venda.Dialogo);
        await cascos.Carregando;
        cascos.Valor = "0";
        cascos.Emprestados = "3";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cascos emprestados de novo");
        await PagarAsync(pdv, venda);

        // Nova venda do cliente: F11 › V, o F3 chega à baixa do comodato (descontar → só a entrada → baixa).
        await pdv.EntrarCodigoAsync("0044");
        await Servico(pdv).EscolherClienteAsync((await pdv.Servicos.GetRequiredService<ConsultasVendaLocal>().ClienteAsync(Cliente, Ct))!, Ct);
        pdv.Tecla(Key.F11);
        await pdv.EsperarFocoAsync("DialogoFuncoes");
        pdv.Tecla(Key.V);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVasilhamesViewModel, "vasilhames");
        await pdv.EsperarFocoAsync("CampoQuantidadeCascos");
        var vasilhames = (DialogoVasilhamesViewModel)venda.Dialogo!;
        Assert.True(vasilhames.BaixaDisponivel);
        pdv.Tecla(Key.F3);
        pdv.Tecla(Key.F3);
        Assert.True(vasilhames.BaixarComodato);
        Assert.Contains("BAIXA DO COMODATO", pdv.Texto("TextoDestinoVasilhames"));
        Assert.Equal("3", vasilhames.Quantidade);
        vasilhames.Quantidade = "4";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "baixa registrada");
        Assert.Equal(
            "Baixa do comodato: 3 casco(s) GARRAFA 600ML RETORNÁVEL devolvido(s) pelo cliente. 1 a mais entraram como devolução comum.",
            pdv.Texto("TextoMensagem"));

        await using var db = Banco(pdv);
        var movimentos = await db.EventosSaida.Where(e => e.Tipo == "vasilhame.movimentado").OrderBy(e => e.SequenciaTerminal).ToListAsync(Ct);
        Assert.Equal([2, 1], movimentos.Select(m => m.VersaoSchema));
        var baixa = JsonNode.Parse(movimentos[0].Payload)!["movimentos_vasilhame"]!;
        Assert.Equal(("baixa_comodato", Cliente.ToString()), (baixa["destino"]!.GetValue<string>(), baixa["pessoa_id"]!.GetValue<string>()));
        Assert.Equal("entrada", JsonNode.Parse(movimentos[1].Payload)!["movimentos_vasilhame"]!["destino"]!.GetValue<string>());
        Assert.Empty(await pdv.Servicos.GetRequiredService<ConsultasVendaLocal>().ComodatoEstimadoAsync(Cliente, Ct));
    }

    [AvaloniaFact]
    public async Task Queda_no_meio_e_a_suspensa_recuperada_sobem_com_os_dois_emprestados_e_os_devolvidos_certos()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var cascos = await CervejasDoClienteAsync(pdv, venda, 6);
        cascos.Valor = "4";
        cascos.Emprestados = "2";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cascos emprestados");

        // A "queda": a venda relida do banco mantém o empréstimo (sem a tabela, os 2 subiriam como devolvidos).
        await venda.RecarregarDoBancoAsync();
        Assert.Equal(2, Servico(pdv).Atual!.TotalEmprestados);

        // Suspensa e recuperada: o empréstimo e o cliente voltam.
        var suspensa = await Servico(pdv).SuspenderAsync(Ct);
        Assert.False(Servico(pdv).VendaAberta);
        await Servico(pdv).RecuperarSuspensaAsync(suspensa.Id, ct: Ct);
        venda.AtualizarTela();
        Assert.Equal((2, (Guid?)Cliente), (Servico(pdv).Atual!.TotalEmprestados, Servico(pdv).Atual!.ClienteId));
        await PagarAsync(pdv, venda);

        await using var db = Banco(pdv);
        var evento = await db.EventosSaida.SingleAsync(e => e.Tipo == "venda.finalizada", Ct);
        var linha = Assert.Single(JsonNode.Parse(evento.Payload)!["vasilhames"]!.AsArray())!;
        Assert.Equal((4, 0, 2), (linha["devolvidos"]!.GetValue<int>(), linha["vendidos"]!.GetValue<int>(), linha["emprestados"]!.GetValue<int>()));
    }

    [AvaloniaFact]
    public async Task Sem_a_v3_anunciada_o_campo_nao_aparece_e_com_ela_aparece()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);

        // Um terminal real contra a API de hoje (0.13.0 a 0.14.1 nas lojas): anuncia a venda v2, não a v3 nem o vasilhame v2.
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            var estado = await db.EstadoConexao.FirstOrDefaultAsync(Ct);
            if (estado is null)
            {
                estado = new EstadoConexao();
                db.EstadoConexao.Add(estado);
            }

            estado.VersoesSchemaNuvem = """{"venda.finalizada":[1,2],"venda.cancelada":[1],"vasilhame.movimentado":[1]}""";
            await db.SaveChangesAsync(Ct);
        }

        var cascos = await CervejasDoClienteAsync(pdv, venda, 2);
        Assert.False(cascos.ComodatoDisponivel);
        Assert.False(pdv.Controle<TextBox>("CampoCascosEmprestados").IsEffectivelyVisible);
        Assert.False(await Servico(pdv).ComodatoDisponivelAsync(Ct));
        Assert.False(await Servico(pdv).BaixaComodatoDisponivelAsync(Ct));
        // Nem pelo serviço (a tela não é a única porta).
        var recusa = await Assert.ThrowsAsync<Core.Comum.RegraNegocioException>(
            () => Servico(pdv).RegistrarCascosAsync(Servico(pdv).Atual!.Itens[^1].Sequencia, 0m, 2, ct: Ct));
        Assert.Equal(ServicoVenda.MensagemComodatoIndisponivel, recusa.Message);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cascos respondidos");

        // A API do F3-B53 anuncia as duas: o campo e a baixa aparecem.
        await using (var db = Banco(pdv))
        {
            var estado = await db.EstadoConexao.SingleAsync(Ct);
            estado.VersoesSchemaNuvem = """{"venda.finalizada":[1,2,3],"venda.cancelada":[1],"vasilhame.movimentado":[1,2]}""";
            await db.SaveChangesAsync(Ct);
        }

        Assert.True(await Servico(pdv).ComodatoDisponivelAsync(Ct));
        Assert.True(await Servico(pdv).BaixaComodatoDisponivelAsync(Ct));
    }

    [AvaloniaFact]
    public async Task Com_o_caixa_livre_o_f11_v_busca_o_cliente_e_da_baixa_no_comodato_dele()
    {
        // PDV 10.12 [PDV-2]: o cliente veio só devolver os 2 cascos emprestados, sem comprar (a devolução avulsa).
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        await SaldoDaNuvemAsync(pdv, Cliente, 2, versao: 100, cursor: 100);

        pdv.Tecla(Key.F11);
        await pdv.EsperarFocoAsync("DialogoFuncoes");
        pdv.Tecla(Key.V);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVasilhamesViewModel, "vasilhames");
        await pdv.EsperarFocoAsync("CampoQuantidadeCascos");
        var vasilhames = (DialogoVasilhamesViewModel)venda.Dialogo!;
        Assert.False(vasilhames.ComVenda);
        Assert.True(vasilhames.BaixaDisponivel);
        Assert.False(pdv.Controle<TextBox>("CampoClienteBaixa").IsEffectivelyVisible);
        Assert.Contains("SÓ A ENTRADA", pdv.Texto("TextoDestinoVasilhames"));

        // F3: a baixa do comodato; sem o cliente buscado, o Enter pede a busca e nada é gravado.
        pdv.Tecla(Key.F3);
        Assert.True(vasilhames.BaixarComodato);
        Assert.Contains("BAIXA DO COMODATO", pdv.Texto("TextoDestinoVasilhames"));
        Assert.True(pdv.Controle<TextBox>("CampoClienteBaixa").IsEffectivelyVisible);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => vasilhames.Erro is not null, "cliente pedido");
        Assert.Equal(ServicoVenda.MensagemBaixaSemCliente, vasilhames.Erro);

        // A busca do cliente (a do F5) no próprio diálogo: o saldo dele aparece e vira a quantidade.
        pdv.Controle<TextBox>("CampoClienteBaixa").Focus();
        await pdv.EsperarFocoAsync("CampoClienteBaixa");
        pdv.Digitar("JOAO");
        await pdv.EsperarAsync(() => vasilhames.ClienteBaixa is not null && vasilhames.ComodatoCliente.Count > 0, "cliente achado");
        Assert.Equal(Cliente, vasilhames.ClienteBaixa!.Id);
        Assert.Equal("Em comodato com JOAO CLIENTE (10): 2 deste casco (o estimado). Acima disso, a devolução é comum.", vasilhames.DescontadoTexto);
        Assert.Equal("2", vasilhames.Quantidade);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "baixa registrada");
        Assert.Equal("Baixa do comodato: 2 casco(s) GARRAFA 600ML RETORNÁVEL devolvido(s) pelo cliente JOAO CLIENTE.", pdv.Texto("TextoMensagem"));
        Assert.True(venda.CaixaLivre);

        await using var db = Banco(pdv);
        var baixa = await db.EventosSaida.SingleAsync(e => e.Tipo == "vasilhame.movimentado", Ct);
        Assert.Equal(2, baixa.VersaoSchema);
        var movimento = JsonNode.Parse(baixa.Payload)!["movimentos_vasilhame"]!;
        Assert.Equal(("baixa_comodato", Cliente.ToString()), (movimento["destino"]!.GetValue<string>(), movimento["pessoa_id"]!.GetValue<string>()));
        Assert.Empty(await pdv.Servicos.GetRequiredService<ConsultasVendaLocal>().ComodatoEstimadoAsync(Cliente, Ct));

        // Com uma venda em andamento, a baixa é só do cliente dela (o serviço recusa outro).
        await pdv.EntrarCodigoAsync("0044");
        var outro = await Assert.ThrowsAsync<Core.Comum.RegraNegocioException>(() => Servico(pdv).BaixarComodatoAsync(Garrafa600, 1m, Cliente, Ct));
        Assert.Contains("identifique o cliente cadastrado", outro.Message);
    }

    [AvaloniaFact]
    public async Task O_comodato_e_conferido_de_novo_no_f10_e_na_conclusao()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var cascos = await CervejasDoClienteAsync(pdv, venda, 2);
        cascos.Valor = "0";
        cascos.Emprestados = "2";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cascos emprestados");

        // O pull desligou a chave: o F10 recusa e orienta voltar aos itens (a venda continua na tela).
        await PrepararAsync(pdv, ligada: false);
        pdv.Tecla(Key.F10);
        await pdv.EsperarAsync(() => pdv.Texto("TextoMensagem")?.Contains("não está mais disponível neste caixa") == true, "recusa sem a chave");
        Assert.IsNotType<DialogoPagamentoViewModel>(venda.Dialogo);

        // Ligada de novo, mas o limite caiu para 1: o cliente ficaria com 2.
        await PrepararAsync(pdv);
        await MaximoAsync(pdv, 1);
        pdv.Tecla(Key.F10);
        await pdv.EsperarAsync(() => pdv.Texto("TextoMensagem")?.Contains("O cliente ficaria com 2 casco(s) em comodato (limite 1)") == true,
            "recusa acima do limite");
        Assert.IsNotType<DialogoPagamentoViewModel>(venda.Dialogo);

        // Os cascos respondidos de novo com a liberação do supervisor: o saldo liberado (2) cobre o F10.
        cascos = await CascosDeNovoAsync(pdv, venda);
        cascos.Valor = "0";
        cascos.Emprestados = "2";
        pdv.Tecla(Key.Enter);
        await LiberarAsync(pdv, venda, "o cliente fica com 2 em comodato (sem supervisor: até 1)");
        Assert.Equal((int?)2, Servico(pdv).Atual!.ComodatoLiberadoAte);
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");

        // Na tela de pagamento, o pull desliga a chave de novo: a conclusão confere e não finaliza.
        await PrepararAsync(pdv, ligada: false);
        var recusa = await Assert.ThrowsAsync<Core.Comum.RegraNegocioException>(() => Servico(pdv).FinalizarAsync(Ct));
        Assert.Contains("não está mais disponível neste caixa", recusa.Message);
        await using (var db = Banco(pdv))
        {
            Assert.False(await db.EventosSaida.AnyAsync(e => e.Tipo == "venda.finalizada", Ct));
        }

        // Ligada, a mesma venda conclui (o liberado pelo supervisor cobre o limite 1) e sobe na v3.
        await PrepararAsync(pdv);
        pdv.Digitar("200");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.CaixaLivre, "venda finalizada");
        await using (var db = Banco(pdv))
        {
            Assert.Equal(3, (await db.EventosSaida.SingleAsync(e => e.Tipo == "venda.finalizada", Ct)).VersaoSchema);
        }
    }

    [AvaloniaFact]
    public async Task Cliente_do_cadastro_rapido_tem_o_termo_sem_codigo_e_depois_de_mesclado_o_supervisor_e_pedido_antes_e_depois_do_pull()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);

        // O cliente criado offline (F5 › Ins, pessoas_locais) leva 6 emprestados: no limite, sem supervisor.
        await pdv.EntrarCodigoAsync("0044");
        var cadastro = await Servico(pdv).CadastrarClienteAsync(new DadosNovoCliente(TipoPessoa.Fisica, "Ana Souza", "11144477735"), ct: Ct);
        var local = cadastro.Cliente.Id;
        Assert.True(cadastro.Cliente.CadastroLocal);
        await pdv.EntrarCodigoAsync("6*0600");
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        var cascos = Assert.IsType<DialogoCascosViewModel>(venda.Dialogo);
        await cascos.Carregando;
        await AmbienteUi.Pausa();
        Assert.True(cascos.ComodatoDisponivel);
        cascos.Valor = "0";
        cascos.Emprestados = "6";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cascos emprestados");
        await PagarAsync(pdv, venda);

        // O termo do cliente local sai pelo serviço sem o código (a nuvem ainda não deu um) e com o CPF mascarado.
        await using (var db = Banco(pdv))
        {
            var termo = RenderizadorEscPos.RenderizarTexto((await db.FilaImpressao.SingleAsync(f => f.TipoDocumento == "vasilhame_termo", Ct)).Conteudo);
            Assert.DoesNotContain("Código:", termo);
            Assert.Contains("CPF/CNPJ: ***.444.777-**", termo);
            Assert.DoesNotContain("11144477735", termo);
            Assert.Contains("6 x GARRAFA 600ML RETORNÁVEL", termo);
        }

        // O pull mescla: a pessoa definitiva chega e o cadastro local fica incorporado nela.
        var definitiva = Guid.Parse("019a0010-0000-7000-8000-00000000c0d1");
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new PessoaRegistro
                {
                    Id = definitiva, Codigo = 20, Nome = "ANA SOUZA", CpfCnpj = "11144477735", Ativa = true, CriadoEm = agora, AtualizadoEm = agora,
                    Versao = 2,
                },
            ],
            Ct);
        await using (var db = Banco(pdv))
        {
            var linha = await db.PessoasLocais.SingleAsync(l => l.Id == local, Ct);
            (linha.Status, linha.PessoaIdFinal) = (StatusPessoaLocal.Incorporada, definitiva);
            await db.SaveChangesAsync(Ct);
        }

        // Antes do pull do saldo (a venda ainda pendente na fila): a nova venda pela definitiva já conta os 6 e pede o supervisor.
        await pdv.EntrarCodigoAsync("0044");
        await Servico(pdv).EscolherClienteAsync((await pdv.Servicos.GetRequiredService<ConsultasVendaLocal>().ClienteAsync(definitiva, Ct))!, Ct);
        await pdv.EntrarCodigoAsync("0600");
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        cascos = Assert.IsType<DialogoCascosViewModel>(venda.Dialogo);
        await cascos.Carregando;
        await AmbienteUi.Pausa();
        Assert.Contains("o cliente tem 6 casco(s)", cascos.ComodatoTexto);
        cascos.Valor = "0";
        cascos.Emprestados = "1";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        Assert.Contains("o cliente fica com 7 em comodato (sem supervisor: até 6)", Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo).Titulo);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is not DialogoLiberacaoViewModel, "pedido recusado");
        Assert.Empty(Servico(pdv).Atual!.CascosEmprestados);

        // Depois do pull: a venda confirmada e refletida (o cursor passou do fim dela) e o saldo de 6 no espelho da definitiva.
        await using (var db = Banco(pdv))
        {
            var finalizada = await db.EventosSaida.SingleAsync(e => e.Tipo == "venda.finalizada", Ct);
            (finalizada.Status, finalizada.VersaoNuvem, finalizada.VersaoNuvemFim, finalizada.Resultado) = (StatusEventoSaida.Confirmado, 100, 110, "{}");
            await db.SaveChangesAsync(Ct);
        }

        await SaldoDaNuvemAsync(pdv, definitiva, 6, versao: 200, cursor: 300);
        Assert.Equal(new Dictionary<Guid, int> { [Garrafa600] = 6 }, await pdv.Servicos.GetRequiredService<ConsultasVendaLocal>().ComodatoEstimadoAsync(local, Ct));
        cascos = await CascosDeNovoAsync(pdv, venda);
        Assert.Contains("o cliente tem 6 casco(s)", cascos.ComodatoTexto);
        cascos.Valor = "0";
        cascos.Emprestados = "1";
        pdv.Tecla(Key.Enter);
        await LiberarAsync(pdv, venda, "o cliente fica com 7 em comodato (sem supervisor: até 6)");
        Assert.Equal(1, Servico(pdv).Atual!.TotalEmprestados);
    }

    [AvaloniaFact]
    public async Task Cancelamento_da_venda_com_emprestimo_orienta_recolher_os_cascos()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var cascos = await CervejasDoClienteAsync(pdv, venda, 6);
        cascos.Valor = "4";
        cascos.Emprestados = "2";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cascos emprestados");
        await PagarAsync(pdv, venda);

        // F12 › Ctrl+Del: além de devolver os 4 vazios trazidos, recolher os 2 emprestados (o cancelamento desfaz o empréstimo).
        pdv.Tecla(Key.F12);
        await pdv.EsperarFocoAsync("CampoFiltroVendas");
        Assert.IsType<DialogoGestaoVendasViewModel>(venda.Dialogo);
        pdv.Tecla(Key.Delete, RawInputModifiers.Control);
        await pdv.EsperarFocoAsync("CampoMotivoCancelamentoVenda");
        var cancelar = Assert.IsType<DialogoCancelarVendaFinalizadaViewModel>(venda.Dialogo);
        Assert.Equal(
            [
                "Devolva ao cliente 4 casco(s) de GARRAFA 600ML RETORNÁVEL.",
                "Recolha do cliente 2 casco(s) de GARRAFA 600ML RETORNÁVEL emprestado(s) em comodato: o cancelamento desfaz o empréstimo.",
            ],
            cancelar.Vazios);
    }

    [Fact]
    public void Termo_do_cliente_do_cadastro_rapido_sai_sem_codigo_e_com_o_cnpj_mascarado()
    {
        var termo = new TermoComodato("ICE BEER CENTRO", "ICE BEER LTDA", "000123", new DateTimeOffset(2026, 12, 25, 15, 0, 0, TimeSpan.Zero),
            "BAR DO ZE LTDA", "11222333000181", null, "MARIA", [new LinhaTermoComodato("GARRAFAO 20L", 1, 12.5m)]);

        var texto = RenderizadorEscPos.RenderizarTexto(LayoutsCaixa.TermoComodato(termo, TimeZoneInfo.Utc));

        Assert.DoesNotContain("Código:", texto);
        Assert.Contains("CPF/CNPJ: **.222.333/0001-**", texto);
        Assert.Contains("1 x GARRAFAO 20L", texto);
        Assert.Contains("R$ 12,50", texto);
        Assert.Equal(2, texto.Split("Documento não fiscal").Length - 1);
    }
}
