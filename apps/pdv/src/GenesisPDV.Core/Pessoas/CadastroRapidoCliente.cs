using System.Globalization;
using System.Text.RegularExpressions;
using GenesisPDV.Core.Comum;

namespace GenesisPDV.Core.Pessoas;

/// <summary>Tipo da pessoa do cadastro rápido (PDV 14.3): física ou jurídica, como o <c>pessoas.tipo</c> da nuvem.</summary>
public static class TipoPessoa
{
    public const string Fisica = "PF";
    public const string Juridica = "PJ";
}

/// <summary>
/// O que o operador digitou no "Novo cliente" (F5 › Ins, PDV 14.3), cru: a validação e a normalização são do
/// <see cref="CadastroRapidoCliente.Validar"/>.
/// </summary>
/// <param name="Tipo"><see cref="TipoPessoa.Fisica"/> ou <see cref="TipoPessoa.Juridica"/>.</param>
/// <param name="Telefone">DDD + número, com ou sem máscara.</param>
/// <param name="Nascimento"><c>dd/mm/aaaa</c> (ou só os 8 números).</param>
public sealed record DadosNovoCliente(
    string Tipo,
    string? Nome,
    string? Documento,
    string? Telefone = null,
    string? Email = null,
    string? Nascimento = null,
    EnderecoNovoCliente? Endereco = null);

/// <summary>O endereço do cadastro rápido, cru. Todo em branco = sem endereço (só delivery e boleto o exigem, PDV 14.3).</summary>
public sealed record EnderecoNovoCliente(
    string? Cep, string? Logradouro, string? Numero, string? Complemento, string? Bairro, string? Cidade, string? Uf)
{
    public bool EmBranco =>
        new[] { Cep, Logradouro, Numero, Complemento, Bairro, Cidade, Uf }.All(string.IsNullOrWhiteSpace);
}

/// <summary>O cadastro conferido e normalizado: o documento sem máscara, o telefone separado em DDD e número.</summary>
public sealed record NovoClienteValidado(
    string Tipo,
    string Nome,
    string Documento,
    string? Ddd,
    string? Telefone,
    string? Email,
    DateOnly? Nascimento,
    EnderecoValidado? Endereco);

/// <summary>O endereço completo do cadastro rápido; a cidade vira o código IBGE no caixa (espelho <c>municipios</c>).</summary>
public sealed record EnderecoValidado(
    string Cep, string Logradouro, string Numero, string? Complemento, string Bairro, string Cidade, string Uf);

/// <summary>
/// Regras do cadastro rápido de cliente no caixa (PDV 14.3; MD 4.4.9; Fase 3, F3-B38): os campos e as validações da tabela
/// da 14.3, com o documento obrigatório (F3-Q11 = D82 para o CPF da pessoa física; D207 para o CNPJ da jurídica), para a
/// nuvem juntar o cadastro com o que ela já tem pelo documento (SYNC 9.18) em vez de criar um duplicado. A nuvem
/// higieniza o que chegar fora das regras (nunca recusa), então o caixa confere tudo antes, com a mensagem do campo.
/// </summary>
public static partial class CadastroRapidoCliente
{
    public const int NomeMinimo = 3;
    public const int NomeMaximo = 60;
    public const int EmailMaximo = 254;
    public const int LogradouroMaximo = 150;
    public const int NumeroMaximo = 20;
    public const int ComplementoMaximo = 80;
    public const int BairroMaximo = 80;
    public const int CidadeMaximo = 80;

    public const string MensagemTipo = "Tipo do cliente: pessoa física (PF) ou jurídica (PJ).";
    public const string MensagemNome = "Nome do cliente: de 3 a 60 caracteres.";
    public const string MensagemCpfObrigatorio =
        "CPF obrigatório para pessoa física (sem o CPF, use só o \"CPF/CNPJ na nota\" e o nome na nota).";
    public const string MensagemCnpjObrigatorio = "CNPJ obrigatório para pessoa jurídica.";
    public const string MensagemCpfInvalido = "CPF inválido: confira os dígitos.";
    public const string MensagemCnpjInvalido = "CNPJ inválido: confira os dígitos.";
    public const string MensagemFisicaComCnpj = "Pessoa física usa CPF (11 números): para um CNPJ, troque o tipo para jurídica [F2].";
    public const string MensagemJuridicaComCpf = "Pessoa jurídica usa CNPJ (14 posições): para um CPF, troque o tipo para física [F2].";
    public const string MensagemTelefone = "Telefone: DDD + número, 10 ou 11 números (ex.: 41 99999-0000).";
    public const string MensagemEmail = "E-mail inválido: confira (ex.: nome@provedor.com.br).";
    public const string MensagemNascimentoFormato = "Nascimento: digite a data como dd/mm/aaaa.";
    public const string MensagemNascimentoPassado = "Nascimento: a data tem de ser passada.";
    public const string MensagemEnderecoIncompleto =
        "Endereço incompleto: preencha CEP, endereço, número, bairro, cidade e UF (ou deixe todos em branco).";
    public const string MensagemCep = "CEP: 8 números.";
    public const string MensagemUf = "UF: a sigla de 2 letras (ex.: PR).";

    /// <summary>O nascimento mais antigo aceito, o mesmo piso da nuvem (<c>higienizarPessoaCaixa</c>).</summary>
    public static readonly DateOnly NascimentoMinimo = new(1900, 1, 1);

    /// <summary>
    /// Confere e normaliza o cadastro (PDV 14.3). <paramref name="hoje"/> é o dia do caixa (o nascimento tem de ser
    /// anterior). Recusa com a mensagem do primeiro campo errado, na ordem da tela.
    /// </summary>
    public static NovoClienteValidado Validar(DadosNovoCliente dados, DateOnly hoje)
    {
        ArgumentNullException.ThrowIfNull(dados);
        if (dados.Tipo is not (TipoPessoa.Fisica or TipoPessoa.Juridica))
        {
            throw new RegraNegocioException(MensagemTipo);
        }

        var nome = Espacos().Replace(dados.Nome ?? string.Empty, " ").Trim();
        if (nome.Length is < NomeMinimo or > NomeMaximo)
        {
            throw new RegraNegocioException(MensagemNome);
        }

        var documento = Documento(dados.Tipo, dados.Documento);
        var (ddd, telefone) = Telefone(dados.Telefone);
        var email = Email(dados.Email);
        var nascimento = Nascimento(dados.Nascimento, hoje);
        var endereco = dados.Endereco is { EmBranco: false } e ? Endereco(e) : null;
        return new NovoClienteValidado(dados.Tipo, nome, documento, ddd, telefone, email, nascimento, endereco);
    }

    /// <summary>O documento do tipo (D82, D207): CPF para a física, CNPJ para a jurídica, com os DVs certos.</summary>
    private static string Documento(string tipo, string? digitado)
    {
        var doc = DocumentoPessoa.Normalizar(digitado);
        var fisica = tipo == TipoPessoa.Fisica;
        if (doc.Length == 0)
        {
            throw new RegraNegocioException(fisica ? MensagemCpfObrigatorio : MensagemCnpjObrigatorio);
        }

        if (fisica && doc.Length == 14)
        {
            throw new RegraNegocioException(MensagemFisicaComCnpj);
        }

        if (!fisica && doc.Length == 11)
        {
            throw new RegraNegocioException(MensagemJuridicaComCpf);
        }

        var valido = fisica ? doc.Length == 11 && doc.All(char.IsAsciiDigit) && DocumentoPessoa.CpfValido(doc) : DocumentoPessoa.CnpjValido(doc);
        return valido ? doc : throw new RegraNegocioException(fisica ? MensagemCpfInvalido : MensagemCnpjInvalido);
    }

    /// <summary>DDD (dois números, o primeiro de 1 a 9) e o número (8 ou 9), como a nuvem aceita.</summary>
    private static (string? Ddd, string? Numero) Telefone(string? digitado)
    {
        if (string.IsNullOrWhiteSpace(digitado))
        {
            return (null, null);
        }

        var digitos = string.Concat(digitado.Where(char.IsAsciiDigit));
        if (digitos.Length is < 10 or > 11 || digitos[0] == '0' || digitado.Any(c => char.IsAsciiLetter(c)))
        {
            throw new RegraNegocioException(MensagemTelefone);
        }

        return (digitos[..2], digitos[2..]);
    }

    private static string? Email(string? digitado)
    {
        var email = (digitado ?? string.Empty).Trim().ToLowerInvariant();
        if (email.Length == 0)
        {
            return null;
        }

        return email.Length <= EmailMaximo && FormatoEmail().IsMatch(email) ? email : throw new RegraNegocioException(MensagemEmail);
    }

    private static DateOnly? Nascimento(string? digitado, DateOnly hoje)
    {
        var texto = (digitado ?? string.Empty).Trim();
        if (texto.Length == 0)
        {
            return null;
        }

        if (!DateOnly.TryParseExact(texto, ["dd/MM/yyyy", "d/M/yyyy", "ddMMyyyy"], CultureInfo.InvariantCulture, DateTimeStyles.None, out var data))
        {
            throw new RegraNegocioException(MensagemNascimentoFormato);
        }

        return data < hoje && data >= NascimentoMinimo ? data : throw new RegraNegocioException(MensagemNascimentoPassado);
    }

    private static EnderecoValidado Endereco(EnderecoNovoCliente e)
    {
        static string? Limpo(string? v) => string.IsNullOrWhiteSpace(v) ? null : Espacos().Replace(v, " ").Trim();
        var (logradouro, numero, bairro, cidade) = (Limpo(e.Logradouro), Limpo(e.Numero), Limpo(e.Bairro), Limpo(e.Cidade));
        var cep = string.Concat((e.Cep ?? string.Empty).Where(char.IsAsciiDigit));
        var uf = (e.Uf ?? string.Empty).Trim().ToUpperInvariant();
        if (string.IsNullOrWhiteSpace(e.Cep) || logradouro is null || numero is null || bairro is null || cidade is null || uf.Length == 0)
        {
            throw new RegraNegocioException(MensagemEnderecoIncompleto);
        }

        if (cep.Length != 8 || (e.Cep ?? string.Empty).Any(char.IsAsciiLetter))
        {
            throw new RegraNegocioException(MensagemCep);
        }

        if (uf.Length != 2 || !uf.All(char.IsAsciiLetterUpper))
        {
            throw new RegraNegocioException(MensagemUf);
        }

        var complemento = Limpo(e.Complemento);
        Tamanho("Endereço", logradouro, LogradouroMaximo);
        Tamanho("Número", numero, NumeroMaximo);
        Tamanho("Complemento", complemento, ComplementoMaximo);
        Tamanho("Bairro", bairro, BairroMaximo);
        Tamanho("Cidade", cidade, CidadeMaximo);
        return new EnderecoValidado(cep, logradouro, numero, complemento, bairro, cidade, uf);
    }

    private static void Tamanho(string campo, string? valor, int maximo)
    {
        if (valor is { Length: var n } && n > maximo)
        {
            throw new RegraNegocioException($"{campo}: até {maximo} caracteres.");
        }
    }

    [GeneratedRegex(@"\s+")]
    private static partial Regex Espacos();

    /// <summary>Um <c>@</c>, sem espaço, e o domínio com ponto (a nuvem confere de novo com o zod).</summary>
    [GeneratedRegex(@"^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$")]
    private static partial Regex FormatoEmail();
}
