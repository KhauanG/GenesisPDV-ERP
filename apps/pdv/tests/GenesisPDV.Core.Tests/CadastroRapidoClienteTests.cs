using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Pessoas;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// Cadastro rápido de cliente no caixa (PDV 14.3; Fase 3, F3-B38; README › decisão 128): os dígitos verificadores do
/// CPF e do CNPJ (o alfanumérico também), os campos da tabela da 14.3 e o documento obrigatório (D82: CPF da pessoa física;
/// D207: CNPJ da jurídica). Documentos de teste (o CPF 529.982.247-25, o CNPJ 11.222.333/0001-81 e o exemplo alfanumérico
/// da Receita).
/// </summary>
public class CadastroRapidoClienteTests
{
    private static readonly DateOnly Hoje = new(2026, 12, 25);

    private static DadosNovoCliente Fisica(string? documento = "529.982.247-25", string? nome = "João da Silva") =>
        new(TipoPessoa.Fisica, nome, documento);

    private static string Recusa(DadosNovoCliente dados) =>
        Assert.Throws<RegraNegocioException>(() => CadastroRapidoCliente.Validar(dados, Hoje)).Message;

    [Theory]
    [InlineData("52998224725", true)]
    [InlineData("529.982.247-25", true)]
    [InlineData("11144477735", true)]
    [InlineData("52998224724", false)]
    [InlineData("11111111111", false)]
    [InlineData("5299822472", false)]
    public void Cpf_confere_os_digitos_verificadores(string cpf, bool valido) =>
        Assert.Equal(valido, DocumentoPessoa.CpfValido(cpf));

    [Theory]
    [InlineData("11222333000181", true)]
    [InlineData("11.222.333/0001-81", true)]
    [InlineData("12ABC34501DE35", true)]
    [InlineData("12.abc.345/01de-35", true)]
    [InlineData("11222333000182", false)]
    [InlineData("00000000000000", false)]
    [InlineData("12ABC34501DE36", false)]
    public void Cnpj_confere_os_digitos_verificadores_tambem_o_alfanumerico(string cnpj, bool valido) =>
        Assert.Equal(valido, DocumentoPessoa.CnpjValido(cnpj));

    [Fact]
    public void Documento_valido_volta_normalizado_e_o_invalido_nulo()
    {
        Assert.Equal("52998224725", DocumentoPessoa.Valido("529.982.247-25"));
        Assert.Equal("12ABC34501DE35", DocumentoPessoa.Valido("12.abc.345/01de-35"));
        Assert.Null(DocumentoPessoa.Valido("529.982.247-24"));
        Assert.Null(DocumentoPessoa.Valido("5299822472A"));
        Assert.Null(DocumentoPessoa.Valido(null));
        Assert.Equal("12ABC34501DE35", DocumentoPessoa.CompletarCnpj("12ABC34501DE"));
    }

    [Fact]
    public void Pessoa_fisica_completa_sai_normalizada()
    {
        var dados = new DadosNovoCliente(
            TipoPessoa.Fisica, "  João   da Silva ", "529.982.247-25", "(41) 99876-5432", " Joao@Exemplo.com ", "05/03/1990",
            new EnderecoNovoCliente("80010-000", "Rua XV de Novembro", "100", null, "Centro", "Curitiba", "pr"));

        var v = CadastroRapidoCliente.Validar(dados, Hoje);

        Assert.Equal((TipoPessoa.Fisica, "João da Silva", "52998224725"), (v.Tipo, v.Nome, v.Documento));
        Assert.Equal(("41", "998765432"), (v.Ddd, v.Telefone));
        Assert.Equal("joao@exemplo.com", v.Email);
        Assert.Equal(new DateOnly(1990, 3, 5), v.Nascimento);
        Assert.Equal(new EnderecoValidado("80010000", "Rua XV de Novembro", "100", null, "Centro", "Curitiba", "PR"), v.Endereco);
    }

    [Fact]
    public void So_nome_e_documento_bastam()
    {
        var v = CadastroRapidoCliente.Validar(Fisica(), Hoje);
        Assert.Null(v.Ddd);
        Assert.Null(v.Telefone);
        Assert.Null(v.Email);
        Assert.Null(v.Nascimento);
        Assert.Null(v.Endereco);

        var pj = CadastroRapidoCliente.Validar(new DadosNovoCliente(TipoPessoa.Juridica, "Bar do Zé Ltda", "12.ABC.345/01DE-35"), Hoje);
        Assert.Equal("12ABC34501DE35", pj.Documento);
    }

    [Fact]
    public void Pessoa_fisica_sem_cpf_e_juridica_sem_cnpj_sao_recusadas()
    {
        Assert.Equal(CadastroRapidoCliente.MensagemCpfObrigatorio, Recusa(Fisica(documento: null)));
        Assert.Equal(CadastroRapidoCliente.MensagemCpfObrigatorio, Recusa(Fisica(documento: " ..-")));
        Assert.Equal(CadastroRapidoCliente.MensagemCnpjObrigatorio, Recusa(new DadosNovoCliente(TipoPessoa.Juridica, "Bar do Zé", "")));
    }

    [Fact]
    public void Documento_do_outro_tipo_ou_com_digito_errado_e_recusado()
    {
        Assert.Equal(CadastroRapidoCliente.MensagemFisicaComCnpj, Recusa(Fisica(documento: "11222333000181")));
        Assert.Equal(CadastroRapidoCliente.MensagemJuridicaComCpf, Recusa(new DadosNovoCliente(TipoPessoa.Juridica, "Bar do Zé", "52998224725")));
        Assert.Equal(CadastroRapidoCliente.MensagemCpfInvalido, Recusa(Fisica(documento: "52998224724")));
        Assert.Equal(CadastroRapidoCliente.MensagemCpfInvalido, Recusa(Fisica(documento: "5299822472A")));
        Assert.Equal(CadastroRapidoCliente.MensagemCnpjInvalido, Recusa(new DadosNovoCliente(TipoPessoa.Juridica, "Bar do Zé", "11222333000182")));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("Jo")]
    [InlineData("   ")]
    public void Nome_curto_ou_vazio_e_recusado(string? nome) =>
        Assert.Equal(CadastroRapidoCliente.MensagemNome, Recusa(Fisica(nome: nome)));

    [Fact]
    public void Nome_acima_de_60_e_tipo_desconhecido_sao_recusados()
    {
        Assert.Equal(CadastroRapidoCliente.MensagemNome, Recusa(Fisica(nome: new string('A', 61))));
        Assert.Equal(CadastroRapidoCliente.MensagemTipo, Recusa(new DadosNovoCliente("PX", "João da Silva", "52998224725")));
    }

    [Theory]
    [InlineData("4199876543", "41", "99876543")]
    [InlineData("(11) 3456-7890", "11", "34567890")]
    public void Telefone_de_10_ou_11_numeros_separa_o_ddd(string telefone, string ddd, string numero)
    {
        var v = CadastroRapidoCliente.Validar(Fisica() with { Telefone = telefone }, Hoje);
        Assert.Equal((ddd, numero), (v.Ddd, v.Telefone));
    }

    [Theory]
    [InlineData("998765432")]
    [InlineData("041998765432")]
    [InlineData("0199876543")]
    [InlineData("41 9987-ABCD")]
    public void Telefone_fora_do_formato_e_recusado(string telefone) =>
        Assert.Equal(CadastroRapidoCliente.MensagemTelefone, Recusa(Fisica() with { Telefone = telefone }));

    [Theory]
    [InlineData("joao")]
    [InlineData("joao@exemplo")]
    [InlineData("jo ao@exemplo.com")]
    [InlineData("joao@@exemplo.com")]
    public void Email_fora_do_formato_e_recusado(string email) =>
        Assert.Equal(CadastroRapidoCliente.MensagemEmail, Recusa(Fisica() with { Email = email }));

    [Fact]
    public void Nascimento_aceita_com_e_sem_barras_e_tem_de_ser_passado()
    {
        Assert.Equal(new DateOnly(1990, 3, 5), CadastroRapidoCliente.Validar(Fisica() with { Nascimento = "05031990" }, Hoje).Nascimento);
        Assert.Equal(CadastroRapidoCliente.MensagemNascimentoFormato, Recusa(Fisica() with { Nascimento = "31/02/1990" }));
        Assert.Equal(CadastroRapidoCliente.MensagemNascimentoFormato, Recusa(Fisica() with { Nascimento = "1990-03-05" }));
        Assert.Equal(CadastroRapidoCliente.MensagemNascimentoPassado, Recusa(Fisica() with { Nascimento = "25/12/2026" }));
        Assert.Equal(CadastroRapidoCliente.MensagemNascimentoPassado, Recusa(Fisica() with { Nascimento = "31/12/1899" }));
    }

    [Fact]
    public void Endereco_e_todo_ou_nada()
    {
        var vazio = new EnderecoNovoCliente(" ", null, "", null, null, null, null);
        Assert.Null(CadastroRapidoCliente.Validar(Fisica() with { Endereco = vazio }, Hoje).Endereco);

        var semBairro = new EnderecoNovoCliente("80010000", "Rua XV", "100", null, null, "Curitiba", "PR");
        Assert.Equal(CadastroRapidoCliente.MensagemEnderecoIncompleto, Recusa(Fisica() with { Endereco = semBairro }));
        var soComplemento = new EnderecoNovoCliente(null, null, null, "Fundos", null, null, null);
        Assert.Equal(CadastroRapidoCliente.MensagemEnderecoIncompleto, Recusa(Fisica() with { Endereco = soComplemento }));
        var cepCurto = new EnderecoNovoCliente("8001000", "Rua XV", "100", null, "Centro", "Curitiba", "PR");
        Assert.Equal(CadastroRapidoCliente.MensagemCep, Recusa(Fisica() with { Endereco = cepCurto }));
        var ufErrada = new EnderecoNovoCliente("80010000", "Rua XV", "100", null, "Centro", "Curitiba", "P1");
        Assert.Equal(CadastroRapidoCliente.MensagemUf, Recusa(Fisica() with { Endereco = ufErrada }));
    }
}
