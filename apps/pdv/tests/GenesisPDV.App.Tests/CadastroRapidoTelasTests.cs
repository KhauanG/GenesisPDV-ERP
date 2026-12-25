using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.App.ViewModels.Central;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Pessoas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// Cadastro rápido de cliente no caixa (F5 › Ins; PDV 14.3; Fase 3, F3-B38; README › decisão 129), só pelo teclado: o
/// "Novo cliente" grava a linha de <c>pessoas_locais</c> e o <c>pessoa.criada_no_caixa</c>, põe o cliente na venda, e a
/// venda paga declara a pessoa como dependência (a Central mostra "depende de: cliente"); o documento que já existe não
/// duplica (o Enter usa o achado; o inativo, não); a cidade fora do espelho não grava nada; a permissão (o supervisor
/// libera e a liberação fica na auditoria; o supervisor sem a permissão não libera); e o portão do recurso: sem o
/// handshake, ou contra a API que não anuncia o tipo, o "Novo cliente" não abre (nunca pelo <c>TipoAceito</c>).
/// Documentos de teste.
/// </summary>
public class CadastroRapidoTelasTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    /// <summary>O <c>versoes_schema</c> do último handshake (nulo: nenhum handshake), criando a linha se falta.</summary>
    private static async Task VersoesNuvemAsync(AmbienteUi pdv, string? versoes)
    {
        await using var db = Banco(pdv);
        var estado = await db.EstadoConexao.FirstOrDefaultAsync(Ct);
        if (estado is null)
        {
            estado = new EstadoConexao();
            db.EstadoConexao.Add(estado);
        }

        estado.VersoesSchemaNuvem = versoes;
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>O supervisor da demonstração (usuário 2, PIN 4321).</summary>
    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");

    private static void PerfilDaMaria(AmbienteUi pdv, Func<IReadOnlySet<string>, IEnumerable<string>> mudar)
    {
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var maria = sessao.Operador!;
        sessao.Operador = maria with { Permissoes = new HashSet<string>(mudar(maria.Permissoes ?? new HashSet<string>()), StringComparer.Ordinal) };
    }

    private static async Task<(long Locais, long Eventos)> GravadosAsync(AmbienteUi pdv)
    {
        await using var db = Banco(pdv);
        return (await db.PessoasLocais.LongCountAsync(Ct), await db.EventosSaida.LongCountAsync(e => e.Tipo == "pessoa.criada_no_caixa", Ct));
    }

    private static async Task<DialogoClienteViewModel> AbrirF5Async(AmbienteUi pdv, VendaViewModel venda)
    {
        if (!pdv.Servicos.GetRequiredService<ServicoVenda>().VendaAberta)
        {
            await pdv.EntrarCodigoAsync("0044");
        }

        pdv.Tecla(Key.F5);
        await pdv.EsperarFocoAsync("CampoDocumentoCliente");
        return Assert.IsType<DialogoClienteViewModel>(venda.Dialogo);
    }

    [AvaloniaFact]
    public async Task Ins_cadastra_o_cliente_na_venda_e_a_venda_paga_espera_o_cadastro()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await using (var db = Banco(pdv))
        {
            var agora = DateTimeOffset.UtcNow;
            db.Set<MunicipioRegistro>().Add(new MunicipioRegistro { CodigoIbge = 4106902, Nome = "Curitiba", Uf = "PR", CriadoEm = agora, AtualizadoEm = agora, Versao = 1 });
            await db.SaveChangesAsync(Ct);
        }

        // O CPF já digitado no F5 vai para o cadastro; o Ins abre o "Novo cliente" com o foco no nome.
        await AbrirF5Async(pdv, venda);
        pdv.Digitar("529.982.247-25");
        pdv.Tecla(Key.Insert);
        await pdv.EsperarFocoAsync("CampoNomeNovoCliente");
        var novo = Assert.IsType<DialogoNovoClienteViewModel>(venda.Dialogo);
        Assert.Equal("529.982.247-25", novo.Documento);
        Assert.Equal("Pessoa física — [F2] troca", pdv.Texto("TextoTipoCliente"));

        // Sem o nome: a recusa do campo, e o diálogo fica.
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => novo.Erro is not null, "nome recusado");
        Assert.Equal(Core.Pessoas.CadastroRapidoCliente.MensagemNome, pdv.Texto("TextoErroNovoCliente"));

        // F2 troca para jurídica: o CPF não serve mais; volta para física.
        pdv.Tecla(Key.F2);
        Assert.Equal("CNPJ (obrigatório)", novo.RotuloDocumento);
        pdv.Digitar("João da Silva");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => novo.Erro == Core.Pessoas.CadastroRapidoCliente.MensagemJuridicaComCpf, "CPF na jurídica");
        pdv.Tecla(Key.F2);

        (novo.Telefone, novo.Cep, novo.Logradouro, novo.Numero, novo.Bairro, novo.Cidade, novo.Uf) =
            ("(41) 99876-5432", "80010-000", "Rua XV de Novembro", "100", "Centro", "Curitiba", "PR");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cliente cadastrado");
        Assert.Equal("Cliente João da Silva cadastrado e na venda.", pdv.Texto("TextoMensagem"));

        PessoaLocalRegistro pessoa;
        await using (var db = Banco(pdv))
        {
            pessoa = await db.PessoasLocais.AsNoTracking().SingleAsync(Ct);
            Assert.Equal(("PF", "João da Silva", "52998224725", "41", "998765432", StatusPessoaLocal.Pendente),
                (pessoa.Tipo, pessoa.Nome, pessoa.CpfCnpj, pessoa.Ddd, pessoa.Telefone, pessoa.Status));
            Assert.Equal(4106902, JsonNode.Parse(pessoa.Endereco!)!["municipio_ibge"]!.GetValue<int>());
            var cadastro = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "pessoa.criada_no_caixa", Ct);
            Assert.Equal(("pessoa", pessoa.Id), (cadastro.AgregadoTipo, cadastro.AgregadoId));
        }

        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        Assert.Equal((Guid?)pessoa.Id, servico.Atual!.ClienteId);
        Assert.Equal("52998224725", servico.Atual.CpfCnpjNota);

        // A venda paga leva o id local e depende da pessoa (SYNC 8.5); a Central mostra a espera pelo cadastro.
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Digitar("20");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.CaixaLivre, "venda finalizada");
        Guid vendaId;
        await using (var db = Banco(pdv))
        {
            var gravada = await db.Vendas.AsNoTracking().SingleAsync(Ct);
            vendaId = gravada.Id;
            Assert.Equal((Guid?)pessoa.Id, gravada.ClienteId);
            var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.finalizada", Ct);
            Assert.Contains($$"""{"agregado_tipo":"pessoa","agregado_id":"{{pessoa.Id}}"}""", evento.Dependencias, StringComparison.Ordinal);
        }

        var detalhe = (await pdv.Servicos.GetRequiredService<ConsultasSincronizacaoLocal>().DetalheAsync(vendaId, Ct))!;
        var dependencia = Assert.Single(detalhe.Dependencias.Values.SelectMany(d => d), d => d.AgregadoTipo == "pessoa");
        Assert.Equal((pessoa.Id, StatusEventoSaida.Pendente), (dependencia.AgregadoId, dependencia.Status));
        Assert.Equal("cliente", TiposEvento.RotuloAgregado(dependencia.AgregadoTipo));
        Assert.Equal("Cadastro de cliente", TiposEvento.Rotulo("pessoa.criada_no_caixa"));

        // O F5 seguinte acha o cliente uma vez só, marcado como "novo" (ainda sem o código da nuvem).
        var busca = await AbrirF5Async(pdv, venda);
        busca.Busca = "joao";
        await pdv.EsperarAsync(() => busca.Selecionado is not null, "cliente encontrado");
        var achado = Assert.Single(busca.Resultados);
        Assert.Equal((pessoa.Id, "novo"), (achado.Id, achado.CodigoExibido));

        // O mesmo CPF de novo: nada é gravado, o diálogo mostra o achado e o Enter seguinte o usa.
        busca.Busca = string.Empty;
        pdv.Tecla(Key.Insert);
        await pdv.EsperarFocoAsync("CampoNomeNovoCliente");
        var repetido = Assert.IsType<DialogoNovoClienteViewModel>(venda.Dialogo);
        (repetido.Nome, repetido.Documento) = ("Outro Nome", "52998224725");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => repetido.Existente is not null, "documento já cadastrado");
        Assert.StartsWith("Já cadastrado: João da Silva (cadastrado neste caixa)", repetido.Erro, StringComparison.Ordinal);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "achado usado");
        Assert.Equal((Guid?)pessoa.Id, servico.Atual!.ClienteId);
        await using (var db = Banco(pdv))
        {
            Assert.Equal(1, await db.PessoasLocais.CountAsync(Ct));
            Assert.Equal(1, await db.EventosSaida.CountAsync(e => e.Tipo == "pessoa.criada_no_caixa", Ct));
        }
    }

    [AvaloniaFact]
    public async Task Cidade_fora_do_espelho_e_documento_de_cliente_inativo_nao_gravam_nada()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await using (var db = Banco(pdv))
        {
            var agora = DateTimeOffset.UtcNow;
            db.Set<MunicipioRegistro>().Add(new MunicipioRegistro { CodigoIbge = 4106902, Nome = "Curitiba", Uf = "PR", CriadoEm = agora, AtualizadoEm = agora, Versao = 1 });
            db.Pessoas.Add(new PessoaRegistro
            {
                Id = Guid.CreateVersion7(),
                Codigo = 12,
                Tipo = "PF",
                Nome = "FULANO INATIVO",
                CpfCnpj = "52998224725",
                Ativa = false,
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
            await db.SaveChangesAsync(Ct);
        }

        await AbrirF5Async(pdv, venda);
        pdv.Tecla(Key.Insert);
        await pdv.EsperarFocoAsync("CampoNomeNovoCliente");
        var novo = Assert.IsType<DialogoNovoClienteViewModel>(venda.Dialogo);

        // A cidade que não está no espelho de municípios na UF: a recusa, e nada é gravado (o endereço não sobe sem o IBGE).
        (novo.Nome, novo.Documento, novo.Cep, novo.Logradouro, novo.Numero, novo.Bairro, novo.Cidade, novo.Uf) =
            ("Ana Souza", "111.444.777-35", "80010-000", "Rua XV de Novembro", "100", "Centro", "Cidade Inventada", "PR");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => novo.Erro is not null, "cidade recusada");
        Assert.Equal(ServicoVenda.MensagemCidadeDesconhecida, pdv.Texto("TextoErroNovoCliente"));
        Assert.Same(novo, venda.Dialogo);
        Assert.Equal((0L, 0L), await GravadosAsync(pdv));

        // O CPF de um cliente inativo no espelho: o aviso não oferece o Enter, e o Enter seguinte não o escolhe.
        novo.Erro = null;
        novo.Documento = "529.982.247-25";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => novo.Existente is not null, "documento do inativo");
        Assert.StartsWith("Já cadastrado, mas inativo: FULANO INATIVO (código 12)", novo.Erro, StringComparison.Ordinal);
        Assert.DoesNotContain("[Enter]", novo.Erro, StringComparison.Ordinal);
        var aviso = novo.Erro;
        novo.Erro = null;
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => novo.Erro is not null, "inativo não escolhido");
        Assert.Equal(aviso, novo.Erro);
        Assert.Same(novo, venda.Dialogo);
        Assert.Null(servico.Atual!.ClienteId);
        Assert.Equal((0L, 0L), await GravadosAsync(pdv));
    }

    [AvaloniaFact]
    public async Task Sem_a_permissao_o_supervisor_libera_e_a_liberacao_fica_na_auditoria()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        PerfilDaMaria(pdv, p => p.Where(x => x != PermissoesPdv.CadastroRapidoCliente));

        // Sem a permissão e sem a liberação, o serviço recusa (o portão não depende só da tela).
        var semPermissao = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.CadastrarClienteAsync(
            new DadosNovoCliente(TipoPessoa.Fisica, "Ana Souza", "11144477735"), ct: Ct));
        Assert.Equal(ServicoVenda.MensagemCadastroSemPermissao, semPermissao.Message);

        // A liberação de um supervisor que também não tem a permissão não vale: nada é gravado.
        var semAPermissao = new Operador(Guid.CreateVersion7(), 3, "joao", "JOAO", 0m, Permissoes: new HashSet<string>(StringComparer.Ordinal));
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.CadastrarClienteAsync(
            new DadosNovoCliente(TipoPessoa.Fisica, "Ana Souza", "11144477735"),
            new LiberacaoConcedida(semAPermissao, "Cliente sem cadastro", DateTimeOffset.UtcNow), Ct));
        Assert.Equal("JOAO não tem a permissão de cadastrar cliente no caixa.", recusa.Message);
        Assert.Equal((0L, 0L), await GravadosAsync(pdv));

        // Pela tela: o Ins pede o supervisor; liberado, o "Novo cliente" abre com o CPF já digitado e grava.
        await AbrirF5Async(pdv, venda);
        pdv.Digitar("111.444.777-35");
        pdv.Tecla(Key.Insert);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.CadastroRapidoCliente, liberacao.Pedido.Permissao);
        Assert.Contains("Cadastrar cliente no caixa", liberacao.Pedido.Titulo, StringComparison.Ordinal);
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Cliente sem cadastro";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoNomeNovoCliente");
        var novo = Assert.IsType<DialogoNovoClienteViewModel>(venda.Dialogo);
        Assert.Equal("111.444.777-35", novo.Documento);
        pdv.Digitar("Ana Souza");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cliente cadastrado com a liberação");

        Assert.Equal((1L, 1L), await GravadosAsync(pdv));
        await using var db = Banco(pdv);
        var pessoa = await db.PessoasLocais.AsNoTracking().SingleAsync(Ct);
        // Quem cadastrou é o operador logado; o supervisor vai na auditoria "liberacao", com o motivo.
        Assert.NotEqual(Carlos, pessoa.CriadoPorId);
        var auditoria = Assert.Single(await db.LogAuditoriaLocal.AsNoTracking().Where(l => l.Acao == "liberacao").ToListAsync(Ct));
        Assert.Equal(((Guid?)Carlos, "Cliente sem cadastro", "pessoas", (Guid?)pessoa.Id, (Guid?)pessoa.CriadoPorId),
            (auditoria.AutorizadoPorId, auditoria.Motivo, auditoria.Entidade, auditoria.RegistroId, auditoria.UsuarioId));
        Assert.Equal((Guid?)pessoa.Id, servico.Atual!.ClienteId);
    }

    [AvaloniaFact]
    public async Task Sem_handshake_ou_contra_a_api_antiga_o_novo_cliente_nao_abre()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        // Um terminal real que ainda não fez o handshake: o TipoAceito trataria a v1 como aceita; o recurso, não.
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        await VersoesNuvemAsync(pdv, null);

        Assert.True(await pdv.Servicos.GetRequiredService<RepositorioCaixa>().TipoAceitoAsync("pessoa.criada_no_caixa", 1, Ct));
        Assert.False(await servico.CadastroRapidoDisponivelAsync(Ct));
        var f5 = await AbrirF5Async(pdv, venda);
        pdv.Tecla(Key.Insert);
        await pdv.EsperarAsync(() => f5.Erro is not null, "recusa do recurso");
        Assert.Equal(ServicoVenda.MensagemCadastroIndisponivel, f5.Erro);
        Assert.Same(f5, venda.Dialogo);

        // A API de hoje (0.13.0 a 0.14.1 nas lojas): anuncia a venda, não o cadastro.
        await VersoesNuvemAsync(pdv, """{"venda.finalizada":[1,2],"venda.cancelada":[1]}""");

        Assert.False(await servico.CadastroRapidoDisponivelAsync(Ct));
        var recusa = await Assert.ThrowsAsync<Core.Comum.RegraNegocioException>(() => servico.CadastrarClienteAsync(
            new Core.Pessoas.DadosNovoCliente(Core.Pessoas.TipoPessoa.Fisica, "João da Silva", "52998224725"), ct: Ct));
        Assert.Equal(ServicoVenda.MensagemCadastroIndisponivel, recusa.Message);

        // Com o tipo anunciado (a API do F3-B53), abre.
        await VersoesNuvemAsync(pdv, """{"venda.finalizada":[1,2],"pessoa.criada_no_caixa":[1]}""");

        Assert.True(await servico.CadastroRapidoDisponivelAsync(Ct));
        f5.Erro = null;
        pdv.Tecla(Key.Insert);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoNovoClienteViewModel, "novo cliente");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo == f5, "volta ao F5");
        await using (var db = Banco(pdv))
        {
            Assert.Equal(0, await db.PessoasLocais.CountAsync(Ct));
        }
    }
}
