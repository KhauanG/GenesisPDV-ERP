using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Credito;

/// <summary>Os tipos de forma de crédito no caixa (MD 3.10.1; PDV 16.8 a 16.10): crediário, crédito de funcionário e boleto.</summary>
public static class TiposFormaCredito
{
    public const string Crediario = "crediario";
    public const string CreditoFuncionario = "credito_funcionario";
    public const string Boleto = "boleto";

    /// <summary>O <c>tipo_forma</c> é de crédito (o <c>outros</c> com a prazo continua direto, F4-B15b).</summary>
    public static bool EhCredito(string? tipoForma) => tipoForma is Crediario or CreditoFuncionario or Boleto;
}

/// <summary>
/// A forma de crédito do espelho <c>formas_pagamento</c> que a verificação lê: as marcas de crédito (<c>a_prazo</c>,
/// <c>credito_funcionario</c>, <c>e_boleto</c>; a nuvem só conta no crédito do cliente a parcela de forma com uma delas,
/// <c>FORMA_DE_CREDITO</c> da API) e os limites das parcelas.
/// </summary>
/// <param name="ParcelasMaximo">O <c>parcelas_maximo</c>; sem <paramref name="PermiteParcelar"/>, só 1.</param>
/// <param name="ParcelaValorMinimo">O <c>parcela_valor_minimo</c> (nulo = sem mínimo).</param>
public sealed record FormaCredito(
    Guid Id,
    string Descricao,
    string TipoForma,
    bool Ativa,
    bool UsaPdv,
    bool APrazo,
    bool CreditoFuncionario,
    bool EBoleto,
    bool PermiteParcelar,
    int ParcelasMaximo,
    decimal? ParcelaValorMinimo)
{
    /// <summary>A forma de crédito: o tipo e uma das marcas (o ERP e a preparação da 0036 mantêm os dois juntos).</summary>
    public bool DeCredito => TiposFormaCredito.EhCredito(TipoForma) && (APrazo || CreditoFuncionario || EBoleto);

    /// <summary>O crédito de funcionário (PDV 16.9): a pessoa com a categoria <c>funcionario</c>.</summary>
    public bool DeFuncionario => TipoForma == TiposFormaCredito.CreditoFuncionario || CreditoFuncionario;

    /// <summary>Quantas parcelas a forma aceita.</summary>
    public int MaximoParcelas => PermiteParcelar ? Math.Max(1, ParcelasMaximo) : 1;
}

/// <summary>
/// O que a verificação lê da pessoa (espelho <c>pessoas</c> e <c>pessoas_categorias</c>, ou o cadastro rápido deste caixa
/// ainda não confirmado, <c>pessoas_locais</c>). Nada da senha: só se há um hash utilizável.
/// </summary>
/// <param name="Id">O id definitivo.</param>
/// <param name="Funcionario">Tem a categoria <c>funcionario</c> viva (PDV 16.9).</param>
/// <param name="CadastroLocal">O cliente cadastrado neste caixa que a nuvem ainda não devolveu (sem categoria nem senha).</param>
public sealed record PessoaCredito(
    Guid Id,
    string Nome,
    bool Ativa,
    bool Excluida,
    string? CpfCnpj,
    bool Funcionario,
    bool BloqueadaCredito,
    bool CadastroLocal);

/// <summary>A senha do cliente nesta venda (PDV 16.8 item 5; plano da Fase 4 › Padrões, "Senha do cliente").</summary>
public enum SituacaoSenhaCliente
{
    /// <summary>Conferida com o <c>pessoas.senha_hash</c> nesta venda.</summary>
    Conferida,

    /// <summary>O hash está no caixa e a senha ainda não foi digitada.</summary>
    Pendente,

    /// <summary>A senha digitada não confere (ainda sem o bloqueio).</summary>
    NaoConfere,

    /// <summary>Sem hash utilizável no caixa (não desceu, ou fora dos limites): o caixa não manda a senha pela rede, pede a liberação.</summary>
    SemHash,

    /// <summary>5 erros seguidos: a senha deste cliente está bloqueada neste caixa por 30 min.</summary>
    Bloqueada,
}

/// <summary>Os códigos das recusas da verificação (estáveis: os testes e as telas comparam o código).</summary>
public static class MotivoRecusaCredito
{
    public const string FormaIndisponivel = "forma_indisponivel";
    public const string ValorInvalido = "valor_invalido";
    public const string PessoaObrigatoria = "pessoa_obrigatoria";
    public const string PessoaInativa = "pessoa_inativa";
    public const string PessoaSemDocumento = "pessoa_sem_documento";
    public const string SemCategoriaFuncionario = "sem_categoria_funcionario";
    public const string CreditoProprio = "credito_proprio";
    public const string BloqueadaManual = "bloqueada_manual";
    public const string Atraso = "atraso";
    public const string SemLimite = "sem_limite";
    public const string LimiteInsuficiente = "limite_insuficiente";
    public const string ParcelasForaDoLimite = "parcelas_fora_do_limite";
    public const string ParcelaAbaixoDoMinimo = "parcela_abaixo_do_minimo";
    public const string ExigeOnline = "exige_online";
    public const string SenhaPendente = "senha_pendente";
    public const string SenhaNaoConfere = "senha_nao_confere";
    public const string SenhaSemHash = "senha_sem_hash";
    public const string SenhaBloqueada = "senha_bloqueada";
}

/// <summary>Uma falha da verificação: a mensagem do balcão e, quando existe, a permissão da liberação que a supera.</summary>
/// <param name="Liberacao">
/// A permissão que o operador precisa ter (ou o supervisor que libera pelo PIN, com <c>pdv.supervisor</c>) para seguir:
/// sempre <see cref="PermissoesPdv.ExcederLimiteCredito"/>, a liberação <c>limite_credito</c> da venda; nula = recusa sem
/// liberação (outra forma de pagamento, ou corrigir o cadastro).
/// </param>
/// <param name="ExigeOutraPessoa">
/// A liberação tem de ser de outra pessoa, mesmo com o operador tendo a <paramref name="Liberacao"/> (PDV 16.9: o crédito
/// de funcionário para o próprio operador; SYNC 14.2, "Funcionário usa crédito para si"): o PIN de um supervisor que não é
/// o operador e cujo <c>usuarios.pessoa_id</c> não é a pessoa da venda, como as liberações que o caixa sempre pede (o PIX
/// manual com <c>pdv.pix_manual_exige_supervisor</c>).
/// </param>
public sealed record FalhaCredito(string Codigo, string Mensagem, string? Liberacao, bool ExigeOutraPessoa = false)
{
    public bool Liberavel => Liberacao is not null;
}

/// <summary>
/// O que a verificação local do pagamento a prazo lê (SYNC 14.1; PDV 16.8, 16.9).
/// </summary>
/// <param name="Pessoa">Nula sem cliente identificado (ou a pessoa que o caixa não conhece).</param>
/// <param name="Estimativa">A estimativa local do crédito (<c>ConsultasCreditoLocal.EstimativaAsync</c>).</param>
/// <param name="Valor">O valor deste pagamento a prazo.</param>
/// <param name="Parcelas">A quantidade de parcelas escolhida.</param>
/// <param name="Agora">O relógio do caixa (o "hoje" do atraso, em dias no fuso da empresa, <see cref="EstimativaCredito.FusoEmpresa"/>).</param>
/// <param name="DiasBloqueioAtraso"><c>financeiro.dias_bloqueio_atraso</c> (padrão 30).</param>
/// <param name="Online">A nuvem respondeu há pouco (<c>estado_conexao.online</c>).</param>
/// <param name="ExigeOnline"><c>pdv.crediario_exige_online</c>.</param>
/// <param name="ExigeSenha"><c>pdv.crediario_exige_senha_cliente</c>.</param>
/// <param name="PessoaDoOperador">A pessoa é a do usuário do operador (<c>usuarios.pessoa_id</c>; o CPF do usuário não desce).</param>
public sealed record EntradaVerificacaoCredito(
    FormaCredito Forma,
    PessoaCredito? Pessoa,
    EstimativaCredito? Estimativa,
    decimal Valor,
    int Parcelas,
    DateTimeOffset Agora,
    int DiasBloqueioAtraso,
    bool Online,
    bool ExigeOnline,
    bool ExigeSenha,
    SituacaoSenhaCliente Senha,
    bool PessoaDoOperador);

/// <summary>
/// O resultado da verificação: as falhas na ordem das verificações, até a primeira sem liberação (inclusive), o atraso e o
/// disponível estimados (para a tela mostrar).
/// </summary>
public sealed record ResultadoVerificacaoCredito(IReadOnlyList<FalhaCredito> Falhas, int Atraso, decimal Disponivel)
{
    /// <summary>Passou em tudo: o pagamento a prazo pode ser lançado.</summary>
    public bool Aprovado => Falhas.Count == 0;

    /// <summary>A falha sem liberação que impede o pagamento (nula quando todas as falhas têm liberação).</summary>
    public FalhaCredito? Recusa => Falhas.FirstOrDefault(f => !f.Liberavel);

    /// <summary>
    /// Todas as falhas têm liberação: segue com a <see cref="PermissoesPdv.ExcederLimiteCredito"/> (do operador ou do
    /// supervisor; com <see cref="PrecisaSupervisor"/>, só do supervisor).
    /// </summary>
    public bool PrecisaLiberacao => Falhas.Count > 0 && Recusa is null;

    /// <summary>
    /// A liberação precisa do PIN de outra pessoa, mesmo com o operador tendo a permissão (uma falha com
    /// <see cref="FalhaCredito.ExigeOutraPessoa"/>: o crédito de funcionário para o próprio operador, PDV 16.9). O PIN aceito é
    /// o de um usuário diferente do operador, com <c>pdv.supervisor</c> e a permissão, e cuja <c>usuarios.pessoa_id</c> não
    /// é a pessoa da venda; a mesma liberação cobre as outras falhas liberáveis.
    /// </summary>
    public bool PrecisaSupervisor => PrecisaLiberacao && Falhas.Any(f => f.ExigeOutraPessoa);

    /// <summary>A mensagem do balcão: a da recusa, senão a da primeira falha que pede a liberação.</summary>
    public string? Mensagem => (Recusa ?? Falhas.FirstOrDefault())?.Mensagem;
}

/// <summary>
/// As verificações locais do pagamento a prazo (SYNC 14.1; PDV 16.8 e 16.9; Fase 4, F4-B26) numa função só, na ordem do
/// plano da Fase 4:
/// <list type="number">
/// <item>a forma ativa, <c>usa_pdv</c> e de crédito;</item>
/// <item>a pessoa obrigatória, <c>ativa</c>, não excluída e com CPF/CNPJ;</item>
/// <item>no crédito do funcionário, a categoria <c>funcionario</c> e, para o próprio operador, a liberação de outra pessoa
/// (<see cref="ResultadoVerificacaoCredito.PrecisaSupervisor"/>: a permissão do próprio operador não basta);</item>
/// <item>não bloqueada (<c>pessoas.bloqueada_credito</c>);</item>
/// <item>o atraso estimado maior que <c>financeiro.dias_bloqueio_atraso</c> ("há mais de N dias") pede a liberação;</item>
/// <item>o disponível estimado (limite 0 = não compra a prazo) pede a liberação;</item>
/// <item>as parcelas da forma (<c>parcelas_maximo</c>, <c>parcela_valor_minimo</c> só com mais de 1 parcela);</item>
/// <item>o <c>pdv.crediario_exige_online</c> sem conexão;</item>
/// <item>a senha do cliente (sem hash, a liberação).</item>
/// </list>
/// Os itens 5, 6, o crédito próprio e a senha sem hash têm a liberação <see cref="PermissoesPdv.ExcederLimiteCredito"/>
/// (SYNC 14.1: "falha em 3–5 → liberação"); os outros recusam. A verificação continua pelas falhas com liberação (uma
/// liberação só supera todas) e para na primeira sem ela.
/// </summary>
public static class VerificadorCredito
{
    public const string MensagemFormaIndisponivel = "Forma de pagamento a prazo indisponível neste caixa.";
    public const string MensagemValorInvalido = "Informe um valor maior que zero, com até 2 casas.";
    public const string MensagemPessoaObrigatoria = "Identifique o cliente (F5) para vender a prazo.";
    public const string MensagemPessoaInativa = "Cliente inativo: não compra a prazo.";
    public const string MensagemPessoaSemDocumento = "Cliente sem CPF/CNPJ no cadastro: não compra a prazo.";
    public const string MensagemSemCategoriaFuncionario = "A pessoa não tem a categoria Funcionário: não usa o crédito de funcionário.";
    public const string MensagemCreditoProprio = "Crédito de funcionário para o próprio operador: peça a liberação do supervisor.";
    public const string MensagemBloqueadaManual = "Cliente com o crédito bloqueado no cadastro: use outra forma de pagamento.";
    public const string MensagemSemLimite = "Cliente sem limite de crédito.";
    public const string MensagemExigeOnline = "Sem conexão com a nuvem: nesta loja a venda a prazo só é aceita com o caixa online.";
    public const string MensagemSenhaPendente = "Digite a senha do cliente.";
    public const string MensagemSenhaNaoConfere = "Senha do cliente não confere.";
    public const string MensagemSenhaSemHash = "Senha do cliente ainda não chegou a este caixa: peça a liberação do supervisor.";
    public const string MensagemSenhaBloqueada = "Senha do cliente bloqueada neste caixa por 30 minutos: use outra forma de pagamento.";

    /// <summary>"Limite insuficiente (disponível R$ 120,00)" (PDV 16.8 item 3).</summary>
    public static string MensagemLimiteInsuficiente(decimal disponivel) => $"Limite insuficiente (disponível R$ {NumeroBr.Dinheiro(disponivel)})";

    /// <summary>"Cliente com parcela vencida há mais de N dias" (PDV 16.8 item 4), com o atraso estimado.</summary>
    public static string MensagemAtraso(int diasBloqueio, int atraso) =>
        $"Cliente com parcela vencida há mais de {diasBloqueio} dias (atraso estimado de {atraso} dias).";

    public static ResultadoVerificacaoCredito Verificar(EntradaVerificacaoCredito e)
    {
        ArgumentNullException.ThrowIfNull(e);
        ArgumentNullException.ThrowIfNull(e.Forma);
        var falhas = new List<FalhaCredito>();
        var atraso = e.Estimativa?.AtrasoEm(e.Agora) ?? 0;
        var disponivel = e.Estimativa?.Disponivel ?? 0m;
        ResultadoVerificacaoCredito Parar(string codigo, string mensagem)
        {
            falhas.Add(new FalhaCredito(codigo, mensagem, null));
            return new ResultadoVerificacaoCredito(falhas, atraso, disponivel);
        }

        void Liberavel(string codigo, string mensagem, bool exigeOutraPessoa = false) =>
            falhas.Add(new FalhaCredito(codigo, mensagem, PermissoesPdv.ExcederLimiteCredito, exigeOutraPessoa));

        // 1. A forma.
        if (!e.Forma.Ativa || !e.Forma.UsaPdv || !e.Forma.DeCredito)
        {
            return Parar(MotivoRecusaCredito.FormaIndisponivel, MensagemFormaIndisponivel);
        }

        if (e.Valor <= 0m || !Arredondamento.CabeEm(e.Valor, Arredondamento.CasasDinheiro))
        {
            return Parar(MotivoRecusaCredito.ValorInvalido, MensagemValorInvalido);
        }

        // 2. A pessoa.
        if (e.Pessoa is not { } pessoa || e.Estimativa is null)
        {
            return Parar(MotivoRecusaCredito.PessoaObrigatoria, MensagemPessoaObrigatoria);
        }

        if (!pessoa.Ativa || pessoa.Excluida)
        {
            return Parar(MotivoRecusaCredito.PessoaInativa, MensagemPessoaInativa);
        }

        if (string.IsNullOrWhiteSpace(pessoa.CpfCnpj))
        {
            return Parar(MotivoRecusaCredito.PessoaSemDocumento, MensagemPessoaSemDocumento);
        }

        // 3. O funcionário (PDV 16.9).
        if (e.Forma.DeFuncionario)
        {
            if (!pessoa.Funcionario)
            {
                return Parar(MotivoRecusaCredito.SemCategoriaFuncionario, MensagemSemCategoriaFuncionario);
            }

            if (e.PessoaDoOperador)
            {
                // A liberação de outra pessoa: quem se beneficia da dívida não a aprova, nem com a permissão no perfil.
                Liberavel(MotivoRecusaCredito.CreditoProprio, MensagemCreditoProprio, exigeOutraPessoa: true);
            }
        }

        // 4. O bloqueio manual (sem liberação: quem pode é o escritório, no cadastro).
        if (pessoa.BloqueadaCredito)
        {
            return Parar(MotivoRecusaCredito.BloqueadaManual, MensagemBloqueadaManual);
        }

        // 5. O atraso estimado.
        if (AtrasoCredito.Bloqueado(atraso, e.DiasBloqueioAtraso))
        {
            Liberavel(MotivoRecusaCredito.Atraso, MensagemAtraso(e.DiasBloqueioAtraso, atraso));
        }

        // 6. O disponível estimado (limite 0 = não compra a prazo).
        if (e.Estimativa.Limite <= 0m)
        {
            Liberavel(MotivoRecusaCredito.SemLimite, MensagemSemLimite);
        }
        else if (e.Valor > disponivel)
        {
            Liberavel(MotivoRecusaCredito.LimiteInsuficiente, MensagemLimiteInsuficiente(disponivel));
        }

        // 7. As parcelas da forma.
        var maximo = e.Forma.MaximoParcelas;
        if (e.Parcelas < 1 || e.Parcelas > maximo)
        {
            return Parar(MotivoRecusaCredito.ParcelasForaDoLimite, maximo == 1 ? "Esta forma não parcela: 1 parcela só." : $"Parcelas: de 1 a {maximo} nesta forma.");
        }

        // O mínimo da parcela é regra do parcelamento (como o ERP, rascunho-erp.ts, e o cadastro, que só o liga com o
        // parcelar): o pagamento em 1 parcela só não o confere.
        var menor = ParcelasCredito.DividirEmParcelas(e.Valor, e.Parcelas).Min();
        if (menor <= 0m || (e.Parcelas > 1 && e.Forma.ParcelaValorMinimo is { } minimo && minimo > 0m && menor < minimo))
        {
            return Parar(
                MotivoRecusaCredito.ParcelaAbaixoDoMinimo,
                e.Forma.ParcelaValorMinimo is { } m && m > 0m
                    ? $"Parcela mínima de R$ {NumeroBr.Dinheiro(m)} nesta forma."
                    : $"O valor não dá R$ 0,01 para cada uma das {e.Parcelas} parcelas.");
        }

        // 8. Sem conexão com a exigência ligada.
        if (e.ExigeOnline && !e.Online)
        {
            return Parar(MotivoRecusaCredito.ExigeOnline, MensagemExigeOnline);
        }

        // 9. A senha do cliente (o cadastro local não tem senha: sem hash).
        if (e.ExigeSenha)
        {
            switch (pessoa.CadastroLocal ? SituacaoSenhaCliente.SemHash : e.Senha)
            {
                case SituacaoSenhaCliente.SemHash:
                    Liberavel(MotivoRecusaCredito.SenhaSemHash, MensagemSenhaSemHash);
                    break;
                case SituacaoSenhaCliente.Bloqueada:
                    return Parar(MotivoRecusaCredito.SenhaBloqueada, MensagemSenhaBloqueada);
                case SituacaoSenhaCliente.Pendente:
                    return Parar(MotivoRecusaCredito.SenhaPendente, MensagemSenhaPendente);
                case SituacaoSenhaCliente.NaoConfere:
                    return Parar(MotivoRecusaCredito.SenhaNaoConfere, MensagemSenhaNaoConfere);
                case SituacaoSenhaCliente.Conferida:
                default:
                    break;
            }
        }

        return new ResultadoVerificacaoCredito(falhas, atraso, disponivel);
    }
}
