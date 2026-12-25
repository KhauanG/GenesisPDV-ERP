using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Outbox;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// O cadastro rápido de cliente no banco local (PDV 14.3; MD 4.4.9; Fase 3, F3-B38; README › decisão 128): a linha de
/// <c>pessoas_locais</c> e o <c>pessoa.criada_no_caixa</c> num commit; o documento único entre <c>pessoas</c> e
/// <c>pessoas_locais</c>; a busca do F5 sobre as duas com um resultado só por cliente (pendente, incorporada e depois do
/// pull); a marca <c>incorporada</c> com o <c>pessoa_id_final</c> do resultado; e o <c>no_espelho_em</c>: a pessoa que
/// chegou ao espelho e saiu dele (purgada ou excluída) não traz a local de volta. Documentos de teste.
/// </summary>
public class PessoasLocaisDadosTests
{
    private static readonly Guid Operador = Guid.Parse("01a18754-76cb-7b74-b2e7-06298fadc1a6");
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PessoaLocalRegistro Pessoa(string documento = "52998224725", string nome = "JOÃO DA SILVA") => new()
    {
        Id = Guid.CreateVersion7(),
        Tipo = documento.Length == 11 ? "PF" : "PJ",
        Nome = nome,
        CpfCnpj = documento,
        CriadoEm = DateTimeOffset.UtcNow,
        CriadoPorId = Operador,
    };

    /// <summary>O evento montado à mão (a fábrica é do Sync); o payload aqui não importa, só o envelope.</summary>
    private static EventoParaOutbox Evento(PessoaLocalRegistro p) =>
        new(Guid.CreateVersion7(), RepositorioPessoasLocais.TipoEvento, 1, "pessoa", p.Id, p.CriadoEm, "{}", new string('0', 64))
        {
            UsuarioId = p.CriadoPorId,
        };

    private static RepositorioPessoasLocais Repositorio(BancoTemporario banco) =>
        new(banco.Fabrica, banco.Relogio, new GravadorOutbox(new RelogioOutboxLocal(banco.Relogio)));

    private static async Task<PessoaRegistro> NoEspelhoAsync(BancoTemporario banco, Guid id, int codigo, string nome, string? documento)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        var agora = DateTimeOffset.UtcNow;
        var pessoa = new PessoaRegistro
        {
            Id = id,
            Codigo = codigo,
            Tipo = "PF",
            Nome = nome,
            CpfCnpj = documento,
            Ativa = true,
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 1,
        };
        db.Pessoas.Add(pessoa);
        await db.SaveChangesAsync(Ct);
        return pessoa;
    }

    [Fact]
    public async Task Cadastro_grava_a_linha_pendente_e_o_evento_num_commit()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var pessoa = Pessoa();

        var resultado = await Repositorio(banco).CadastrarAsync(pessoa, Evento(pessoa), Ct);

        Assert.False(resultado.JaExistia);
        Assert.True(resultado.Cliente.CadastroLocal);
        Assert.Equal("novo", resultado.Cliente.CodigoExibido);
        Assert.Equal("pendente", banco.Escalar($"select status from pessoas_locais where id = '{pessoa.Id}'"));
        Assert.Equal(DBNull.Value, banco.Escalar($"select pessoa_id_final from pessoas_locais where id = '{pessoa.Id}'"));
        Assert.Equal(1L, banco.Escalar($"select count(*) from eventos_saida where tipo = 'pessoa.criada_no_caixa' and agregado_id = '{pessoa.Id}'"));
        Assert.True(await Repositorio(banco).EhLocalAsync(pessoa.Id, Ct));
        Assert.False(await Repositorio(banco).EhLocalAsync(Guid.CreateVersion7(), Ct));
        Assert.False(await Repositorio(banco).EhLocalAsync(null, Ct));
    }

    [Fact]
    public async Task Documento_que_ja_existe_no_espelho_ou_nas_locais_nao_grava_nada_e_volta_o_achado()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var repo = Repositorio(banco);
        var noEspelho = await NoEspelhoAsync(banco, Guid.CreateVersion7(), 10, "JOÃO CLIENTE", "52998224725");
        var primeira = Pessoa("11222333000181", "BAR DO ZÉ LTDA");
        await repo.CadastrarAsync(primeira, Evento(primeira), Ct);

        var mesmoCpf = Pessoa("52998224725");
        var doEspelho = await repo.CadastrarAsync(mesmoCpf, Evento(mesmoCpf), Ct);
        var outra = Pessoa("11222333000181", "OUTRO NOME");
        var daLocal = await repo.CadastrarAsync(outra, Evento(outra), Ct);

        Assert.True(doEspelho.JaExistia);
        Assert.Equal((noEspelho.Id, 10, false), (doEspelho.Cliente.Id, doEspelho.Cliente.Codigo, doEspelho.Cliente.CadastroLocal));
        Assert.True(daLocal.JaExistia);
        Assert.Equal((primeira.Id, "BAR DO ZÉ LTDA", true), (daLocal.Cliente.Id, daLocal.Cliente.Nome, daLocal.Cliente.CadastroLocal));
        Assert.Equal(1L, banco.Escalar("select count(*) from pessoas_locais"));
        Assert.Equal(1L, banco.Escalar("select count(*) from eventos_saida"));
    }

    [Fact]
    public async Task O_indice_unico_recusa_o_documento_repetido_entre_as_locais()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        await using var db = banco.Fabrica.CreateDbContext();
        db.PessoasLocais.AddRange(Pessoa(), Pessoa());
        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync(Ct));
    }

    [Fact]
    public async Task Evento_de_outra_pessoa_e_recusado_antes_de_gravar()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var pessoa = Pessoa();
        await Assert.ThrowsAsync<InvalidOperationException>(() => Repositorio(banco).CadastrarAsync(pessoa, Evento(Pessoa()), Ct));
        Assert.Equal(0L, banco.Escalar("select count(*) from pessoas_locais"));
    }

    [Fact]
    public async Task Busca_mostra_um_resultado_por_cliente_antes_durante_e_depois_do_pull()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasVendaLocal(banco.Fabrica);
        var pessoa = Pessoa();
        await Repositorio(banco).CadastrarAsync(pessoa, Evento(pessoa), Ct);

        // Pendente: a busca por nome, por documento e pelo id da venda acha a linha local.
        var antes = Assert.Single(await consultas.BuscarClientesAsync("joao silva", Ct));
        Assert.Equal((pessoa.Id, true), (antes.Id, antes.CadastroLocal));
        Assert.Equal(pessoa.Id, Assert.Single(await consultas.BuscarClientesAsync("529982", Ct)).Id);
        Assert.Equal(pessoa.Id, (await consultas.ClientePorDocumentoAsync("52998224725", Ct))?.Id);
        Assert.Equal("JOÃO DA SILVA", (await consultas.ClienteAsync(pessoa.Id, Ct))?.Nome);

        // Incorporada (o resultado do push chegou), a pessoa definitiva ainda fora do espelho: continua a local.
        await IncorporarAsync(banco, pessoa.Id, pessoa.Id);
        Assert.Equal(pessoa.Id, Assert.Single(await consultas.BuscarClientesAsync("joao silva", Ct)).Id);

        // O pull trouxe a pessoa (a nuvem a criou com o id local): só a do espelho, com o código.
        await NoEspelhoAsync(banco, pessoa.Id, 42, "JOÃO DA SILVA", "52998224725");
        var depois = Assert.Single(await consultas.BuscarClientesAsync("joao silva", Ct));
        Assert.Equal((pessoa.Id, 42, false), (depois.Id, depois.Codigo, depois.CadastroLocal));
        Assert.Equal(42, (await consultas.ClienteAsync(pessoa.Id, Ct))?.Codigo);
    }

    [Fact]
    public async Task Mesclada_pelo_cpf_some_da_busca_quando_a_definitiva_ou_o_alias_chega()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasVendaLocal(banco.Fabrica);
        var pessoa = Pessoa("11144477735", "MARIA SOUZA");
        await Repositorio(banco).CadastrarAsync(pessoa, Evento(pessoa), Ct);
        var definitiva = Guid.CreateVersion7();
        await IncorporarAsync(banco, pessoa.Id, definitiva);
        Assert.Equal(pessoa.Id, Assert.Single(await consultas.BuscarClientesAsync("maria", Ct)).Id);

        // A definitiva desce (com outro nome e sem o documento, como uma pessoa antiga do ERP): ela é que aparece.
        await NoEspelhoAsync(banco, definitiva, 7, "MARIA S. SOUZA", null);
        var achado = Assert.Single(await consultas.BuscarClientesAsync("maria", Ct));
        Assert.Equal(definitiva, achado.Id);

        // Sem o resultado (o banco restaurado), o alias que desceu basta.
        var outra = Pessoa("52998224725", "JOSE ALIAS");
        await Repositorio(banco).CadastrarAsync(outra, Evento(outra), Ct);
        var pessoaDoAlias = await NoEspelhoAsync(banco, Guid.CreateVersion7(), 8, "JOSÉ DO ERP", null);
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var agora = DateTimeOffset.UtcNow;
            db.Set<PessoaAliasRegistro>().Add(new PessoaAliasRegistro
            {
                Id = Guid.CreateVersion7(),
                AliasId = outra.Id,
                PessoaId = pessoaDoAlias.Id,
                Motivo = "mesclada_cpf",
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 1,
            });
            await db.SaveChangesAsync(Ct);
        }

        Assert.DoesNotContain(await consultas.BuscarClientesAsync("jose", Ct), c => c.CadastroLocal);
    }

    [Fact]
    public async Task Pessoa_da_nuvem_com_o_mesmo_documento_e_outro_id_esconde_a_local_pendente()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasVendaLocal(banco.Fabrica);
        var pessoa = Pessoa();
        await Repositorio(banco).CadastrarAsync(pessoa, Evento(pessoa), Ct);

        // O pull trouxe uma pessoa da nuvem com o CPF, antes do resultado e sem alias: um resultado só, o do espelho.
        var daNuvem = await NoEspelhoAsync(banco, Guid.CreateVersion7(), 15, "JOÃO DA SILVA", "52998224725");
        var achado = Assert.Single(await consultas.BuscarClientesAsync("joao silva", Ct));
        Assert.Equal((daNuvem.Id, 15, false), (achado.Id, achado.Codigo, achado.CadastroLocal));
        Assert.Equal(StatusPessoaLocal.Pendente, banco.Escalar($"select status from pessoas_locais where id = '{pessoa.Id}'"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Pessoa_purgada_ou_excluida_depois_de_chegar_ao_espelho_nao_traz_a_local_de_volta(bool purgada)
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasVendaLocal(banco.Fabrica);
        var repo = Repositorio(banco);
        var pessoa = Pessoa();
        await repo.CadastrarAsync(pessoa, Evento(pessoa), Ct);
        await IncorporarAsync(banco, pessoa.Id, pessoa.Id);

        // O pull traz a pessoa (com o id local) e marca a linha no mesmo commit: os dados pessoais saem do caixa.
        await NoEspelhoAsync(banco, pessoa.Id, 42, "JOÃO DA SILVA", "52998224725");
        Assert.Equal(1, await MarcarNoEspelhoAsync(banco));
        Assert.NotEqual(DBNull.Value, banco.Escalar($"select no_espelho_em from pessoas_locais where id = '{pessoa.Id}'"));
        Assert.Equal(DBNull.Value, banco.Escalar($"select coalesce(cpf_cnpj, ddd, telefone, email, nascimento, endereco) from pessoas_locais where id = '{pessoa.Id}'"));
        Assert.Equal(0, await MarcarNoEspelhoAsync(banco));

        // Depois a loja perde a relevância (a purga da D19) ou o ERP exclui a pessoa (D205).
        banco.Escalar(purgada
            ? $"delete from pessoas where id = '{pessoa.Id}'"
            : $"update pessoas set excluido_em = '2026-12-25T12:00:00.000Z' where id = '{pessoa.Id}'");

        Assert.Empty(await consultas.BuscarClientesAsync("joao silva", Ct));
        Assert.Empty(await consultas.BuscarClientesAsync("529982", Ct));
        Assert.Null(await consultas.ClientePorDocumentoAsync("52998224725", Ct));
        // A venda antiga com o id local ainda mostra o nome.
        Assert.Equal("JOÃO DA SILVA", (await consultas.ClienteAsync(pessoa.Id, Ct))?.Nome);

        // O mesmo CPF faz um cadastro novo, sem ligação com o antigo (D205).
        var denovo = Pessoa("52998224725", "JOÃO DA SILVA NOVO");
        var resultado = await repo.CadastrarAsync(denovo, Evento(denovo), Ct);
        Assert.False(resultado.JaExistia);
        Assert.Equal(denovo.Id, Assert.Single(await consultas.BuscarClientesAsync("joao silva", Ct)).Id);
    }

    [Fact]
    public async Task Incorporar_com_a_definitiva_ja_no_espelho_marca_a_linha_no_mesmo_commit()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var consultas = new ConsultasVendaLocal(banco.Fabrica);
        var pessoa = Pessoa("11144477735", "MARIA SOUZA");
        await Repositorio(banco).CadastrarAsync(pessoa, Evento(pessoa), Ct);
        var definitiva = await NoEspelhoAsync(banco, Guid.CreateVersion7(), 7, "MARIA S. SOUZA", null);

        // A nuvem juntou com uma pessoa que já estava no espelho (sem documento nele): o resultado já marca.
        await IncorporarAsync(banco, pessoa.Id, definitiva.Id);
        Assert.NotEqual(DBNull.Value, banco.Escalar($"select no_espelho_em from pessoas_locais where id = '{pessoa.Id}'"));
        Assert.Equal(DBNull.Value, banco.Escalar($"select cpf_cnpj from pessoas_locais where id = '{pessoa.Id}'"));

        // A definitiva sai do espelho: a local não volta.
        banco.Escalar($"delete from pessoas where id = '{definitiva.Id}'");
        Assert.Empty(await consultas.BuscarClientesAsync("maria", Ct));
        Assert.Null(await consultas.ClientePorDocumentoAsync("11144477735", Ct));
    }

    [Fact]
    public async Task Incorporar_le_o_pessoa_id_final_do_resultado_e_ignora_o_que_nao_e_do_cadastro()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var pessoa = Pessoa();
        await Repositorio(banco).CadastrarAsync(pessoa, Evento(pessoa), Ct);
        var definitiva = Guid.CreateVersion7();

        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var e = await db.EventosSaida.SingleAsync(Ct);
            // Pendente no outbox: nada muda.
            await RepositorioPessoasLocais.IncorporarAsync(db, e, Ct);
            Assert.Equal(StatusPessoaLocal.Pendente, (await db.PessoasLocais.SingleAsync(Ct)).Status);

            e.Status = StatusEventoSaida.Confirmado;
            e.Resultado = $$"""{"pessoa_id_final":"{{definitiva}}","mesclada":true,"motivo":"mesclada_cpf"}""";
            await RepositorioPessoasLocais.IncorporarAsync(db, e, Ct);
            await db.SaveChangesAsync(Ct);
        }

        Assert.Equal("incorporada", banco.Escalar($"select status from pessoas_locais where id = '{pessoa.Id}'"));
        Assert.Equal(definitiva.ToString(), banco.Escalar($"select pessoa_id_final from pessoas_locais where id = '{pessoa.Id}'"));
        Assert.Equal(definitiva, RepositorioPessoasLocais.PessoaIdFinal($$"""{"pessoa_id_final":"{{definitiva}}"}"""));
        Assert.Null(RepositorioPessoasLocais.PessoaIdFinal("{}"));
        Assert.Null(RepositorioPessoasLocais.PessoaIdFinal("""{"pessoa_id_final":"x"}"""));
        Assert.Null(RepositorioPessoasLocais.PessoaIdFinal("não é json"));
        Assert.Null(RepositorioPessoasLocais.PessoaIdFinal(null));
    }

    [Fact]
    public async Task Municipio_pelo_nome_sem_acento_e_pela_uf()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var agora = DateTimeOffset.UtcNow;
            db.Set<MunicipioRegistro>().AddRange(
                new MunicipioRegistro { CodigoIbge = 4106902, Nome = "Curitiba", Uf = "PR", CriadoEm = agora, AtualizadoEm = agora, Versao = 1 },
                new MunicipioRegistro { CodigoIbge = 3550308, Nome = "São Paulo", Uf = "SP", CriadoEm = agora, AtualizadoEm = agora, Versao = 1 });
            await db.SaveChangesAsync(Ct);
        }

        var repo = Repositorio(banco);
        Assert.Equal(3550308, await repo.MunicipioAsync("sao paulo", "SP", Ct));
        Assert.Equal(4106902, await repo.MunicipioAsync(" CURITIBA ", "PR", Ct));
        Assert.Null(await repo.MunicipioAsync("Curitiba", "SP", Ct));
    }

    /// <summary>A marca que o pull aplica no commit da página (<see cref="RepositorioPessoasLocais.MarcarNoEspelhoAsync"/>).</summary>
    private static async Task<int> MarcarNoEspelhoAsync(BancoTemporario banco)
    {
        await using var conexao = banco.AbrirConexao();
        return await RepositorioPessoasLocais.MarcarNoEspelhoAsync(conexao, null, DateTimeOffset.UtcNow, Ct);
    }

    private static async Task IncorporarAsync(BancoTemporario banco, Guid pessoaId, Guid final)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        var e = await db.EventosSaida.SingleAsync(x => x.AgregadoId == pessoaId, Ct);
        e.Status = StatusEventoSaida.Confirmado;
        e.Resultado = $$"""{"pessoa_id_final":"{{final}}"}""";
        await RepositorioPessoasLocais.IncorporarAsync(db, e, Ct);
        await db.SaveChangesAsync(Ct);
    }
}
