using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Credito;

namespace GenesisPDV.Core.Tests.Credito;

/// <summary>
/// As verificações locais do pagamento a prazo (SYNC 14.1; PDV 16.8 e 16.9; Fase 4, F4-B26): cada recusa com a mensagem do
/// balcão, as que têm a liberação <c>pdv.pagamento.exceder_limite_credito</c> e as que não têm, e o atraso no limite exato
/// com o espelho calculado há dias.
/// </summary>
public class VerificadorCreditoTests
{
    /// <summary>02/01/2027, 15h em Brasília.</summary>
    private static readonly DateTimeOffset Agora = new(2027, 1, 2, 18, 0, 0, TimeSpan.Zero);

    private static readonly FormaCredito Caderneta =
        new(Guid.CreateVersion7(), "CADERNETA", TiposFormaCredito.Crediario, true, true, true, false, false, true, 3, 10m);

    private static readonly FormaCredito Funcionario =
        new(Guid.CreateVersion7(), "FUNCIONARIO", TiposFormaCredito.CreditoFuncionario, true, true, false, true, false, false, 1, null);

    private static readonly PessoaCredito Cliente = new(Guid.CreateVersion7(), "CLIENTE DE TESTE", true, false, "52998224725", false, false, false);

    private static EstimativaCredito Estimativa(
        decimal limite = 500m, decimal saldoAberto = 100m, decimal vendas = 0m, decimal recebimentos = 0m, decimal saldoVencido = 0m,
        int maiorAtraso = 0, DateTimeOffset? calculadoEm = null) =>
        new(Cliente.Id, limite, OrigemLimiteCredito.Pessoa, limite, saldoAberto, vendas, recebimentos, saldoVencido, maiorAtraso,
            calculadoEm ?? Agora, 1_000);

    private static EntradaVerificacaoCredito Entrada(
        FormaCredito? forma = null, PessoaCredito? pessoa = null, EstimativaCredito? estimativa = null, decimal valor = 90m, int parcelas = 3,
        int diasBloqueio = 30, bool online = true, bool exigeOnline = false, bool exigeSenha = false,
        SituacaoSenhaCliente senha = SituacaoSenhaCliente.Pendente, bool doOperador = false, bool semPessoa = false) =>
        new(forma ?? Caderneta, semPessoa ? null : pessoa ?? Cliente, estimativa ?? Estimativa(), valor, parcelas, Agora, diasBloqueio, online,
            exigeOnline, exigeSenha, senha, doOperador);

    private static ResultadoVerificacaoCredito Verificar(EntradaVerificacaoCredito e) => VerificadorCredito.Verificar(e);

    private static void Recusa(ResultadoVerificacaoCredito r, string codigo)
    {
        Assert.False(r.Aprovado);
        Assert.False(r.PrecisaLiberacao);
        Assert.Equal(codigo, r.Recusa!.Codigo);
        Assert.Null(r.Recusa.Liberacao);
    }

    private static void Liberacao(ResultadoVerificacaoCredito r, params string[] codigos)
    {
        Assert.False(r.Aprovado);
        Assert.True(r.PrecisaLiberacao);
        Assert.Equal(codigos.Contains(MotivoRecusaCredito.CreditoProprio), r.PrecisaSupervisor);
        Assert.Equal(codigos, r.Falhas.Select(f => f.Codigo));
        Assert.All(r.Falhas, f => Assert.Equal(PermissoesPdv.ExcederLimiteCredito, f.Liberacao));
    }

    [Fact]
    public void Dentro_do_limite_passa_e_mostra_o_disponivel()
    {
        var r = Verificar(Entrada());
        Assert.True(r.Aprovado);
        Assert.Null(r.Mensagem);
        Assert.Equal((0, 400m), (r.Atraso, r.Disponivel));
    }

    [Theory]
    [InlineData(false, true, true)]
    [InlineData(true, false, true)]
    [InlineData(true, true, false)]
    public void Forma_inativa_fora_do_pdv_ou_sem_marca_de_credito_recusa(bool ativa, bool usaPdv, bool aPrazo)
    {
        var forma = Caderneta with { Ativa = ativa, UsaPdv = usaPdv, APrazo = aPrazo };
        Recusa(Verificar(Entrada(forma)), MotivoRecusaCredito.FormaIndisponivel);
    }

    [Fact]
    public void Tipo_outros_com_a_marca_a_prazo_nao_e_credito_no_caixa()
    {
        // O "outros" a prazo do F4-B15b lança direto (não é forma de crédito do cliente).
        Recusa(Verificar(Entrada(Caderneta with { TipoForma = "outros" })), MotivoRecusaCredito.FormaIndisponivel);
    }

    [Theory]
    [InlineData("0")]
    [InlineData("-1")]
    [InlineData("10.005")]
    public void Valor_zero_negativo_ou_com_tres_casas_recusa(string valor)
    {
        Recusa(Verificar(Entrada(valor: decimal.Parse(valor, System.Globalization.CultureInfo.InvariantCulture))), MotivoRecusaCredito.ValorInvalido);
    }

    [Fact]
    public void Sem_cliente_recusa()
    {
        var r = Verificar(Entrada(semPessoa: true));
        Recusa(r, MotivoRecusaCredito.PessoaObrigatoria);
        Assert.Equal(VerificadorCredito.MensagemPessoaObrigatoria, r.Mensagem);
    }

    [Fact]
    public void Cliente_inativo_ou_excluido_recusa()
    {
        Recusa(Verificar(Entrada(pessoa: Cliente with { Ativa = false })), MotivoRecusaCredito.PessoaInativa);
        Recusa(Verificar(Entrada(pessoa: Cliente with { Excluida = true })), MotivoRecusaCredito.PessoaInativa);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void Cliente_sem_cpf_ou_cnpj_recusa(string? documento)
    {
        Recusa(Verificar(Entrada(pessoa: Cliente with { CpfCnpj = documento })), MotivoRecusaCredito.PessoaSemDocumento);
    }

    [Fact]
    public void Credito_de_funcionario_sem_a_categoria_recusa()
    {
        var r = Verificar(Entrada(Funcionario, parcelas: 1));
        Recusa(r, MotivoRecusaCredito.SemCategoriaFuncionario);
        Assert.Equal(VerificadorCredito.MensagemSemCategoriaFuncionario, r.Mensagem);
    }

    [Fact]
    public void Credito_de_funcionario_com_a_categoria_passa_e_o_proprio_operador_pede_a_liberacao()
    {
        var funcionario = Cliente with { Funcionario = true };
        Assert.True(Verificar(Entrada(Funcionario, funcionario, parcelas: 1)).Aprovado);
        Liberacao(Verificar(Entrada(Funcionario, funcionario, parcelas: 1, doOperador: true)), MotivoRecusaCredito.CreditoProprio);

        // A caderneta para o próprio operador não é o crédito de funcionário: não pede nada.
        Assert.True(Verificar(Entrada(pessoa: funcionario, doOperador: true)).Aprovado);
    }

    /// <summary>
    /// O crédito de funcionário para si mesmo pede sempre outra pessoa (PDV 16.9; SYNC 14.2, "Funcionário usa crédito para
    /// si"): a permissão do próprio operador (o gerente com <c>pdv.pagamento.exceder_limite_credito</c>) não basta, e a mesma
    /// liberação do supervisor cobre as outras falhas; sem o crédito próprio, a liberação comum (o operador com a permissão
    /// passa sozinho).
    /// </summary>
    [Fact]
    public void Credito_proprio_pede_o_supervisor_mesmo_com_a_permissao_do_operador()
    {
        var funcionario = Cliente with { Funcionario = true };
        var r = Verificar(Entrada(Funcionario, funcionario, parcelas: 1, doOperador: true));
        Assert.True(r.PrecisaSupervisor);
        var falha = Assert.Single(r.Falhas);
        Assert.True(falha.ExigeOutraPessoa);
        Assert.Equal(VerificadorCredito.MensagemCreditoProprio, r.Mensagem);

        // Com o limite estourado junto: uma liberação só, e ainda de outra pessoa.
        r = Verificar(Entrada(Funcionario, funcionario, Estimativa(limite: 100m, saldoAberto: 90m), valor: 50m, parcelas: 1, doOperador: true));
        Liberacao(r, MotivoRecusaCredito.CreditoProprio, MotivoRecusaCredito.LimiteInsuficiente);
        Assert.False(r.Falhas[1].ExigeOutraPessoa);

        // O limite estourado sem o crédito próprio: a liberação comum.
        r = Verificar(Entrada(Funcionario, funcionario, Estimativa(limite: 100m, saldoAberto: 90m), valor: 50m, parcelas: 1));
        Liberacao(r, MotivoRecusaCredito.LimiteInsuficiente);
        Assert.False(r.PrecisaSupervisor);

        // A recusa seguinte para a verificação: não há liberação a pedir.
        r = Verificar(Entrada(Funcionario, funcionario with { BloqueadaCredito = true }, parcelas: 1, doOperador: true));
        Recusa(r, MotivoRecusaCredito.BloqueadaManual);
        Assert.False(r.PrecisaSupervisor);
    }

    [Fact]
    public void Bloqueio_manual_recusa_sem_liberacao()
    {
        Recusa(Verificar(Entrada(pessoa: Cliente with { BloqueadaCredito = true })), MotivoRecusaCredito.BloqueadaManual);
    }

    /// <summary>O espelho calculado há 5 dias com 25 de atraso: 30 no limite exato (N = 30) passa; há 6 dias, 31, bloqueia.</summary>
    [Fact]
    public void Atraso_no_limite_exato_passa_e_um_dia_alem_pede_a_liberacao()
    {
        var noLimite = Estimativa(saldoVencido: 50m, maiorAtraso: 25, calculadoEm: Agora.AddDays(-5));
        var r = Verificar(Entrada(estimativa: noLimite));
        Assert.True(r.Aprovado);
        Assert.Equal(30, r.Atraso);

        var alem = Estimativa(saldoVencido: 50m, maiorAtraso: 25, calculadoEm: Agora.AddDays(-6));
        r = Verificar(Entrada(estimativa: alem));
        Liberacao(r, MotivoRecusaCredito.Atraso);
        Assert.Equal(31, r.Atraso);
        Assert.Equal("Cliente com parcela vencida há mais de 30 dias (atraso estimado de 31 dias).", r.Mensagem);
    }

    [Fact]
    public void Atraso_sem_saldo_vencido_e_zero_e_o_calculado_no_futuro_nao_diminui()
    {
        Assert.True(Verificar(Entrada(estimativa: Estimativa(maiorAtraso: 90, calculadoEm: Agora.AddDays(-60)))).Aprovado);
        var futuro = Estimativa(saldoVencido: 10m, maiorAtraso: 31, calculadoEm: Agora.AddDays(3));
        Assert.Equal(31, Verificar(Entrada(estimativa: futuro)).Atraso);
    }

    /// <summary>O dia do calendário no fuso da empresa: 21h30 de Brasília ainda é o mesmo dia, mesmo já sendo o seguinte em UTC.</summary>
    [Fact]
    public void Atraso_conta_o_dia_no_fuso_da_empresa()
    {
        var calculado = new DateTimeOffset(2027, 1, 1, 12, 0, 0, TimeSpan.Zero);
        var estimativa = Estimativa(saldoVencido: 10m, maiorAtraso: 0, calculadoEm: calculado);
        Assert.Equal(DiaOperacional.FusoPadrao, estimativa.FusoEmpresa);
        Assert.Equal(0, estimativa.AtrasoEm(new DateTimeOffset(2027, 1, 2, 0, 30, 0, TimeSpan.Zero)));
        Assert.Equal(1, estimativa.AtrasoEm(new DateTimeOffset(2027, 1, 2, 3, 30, 0, TimeSpan.Zero)));
    }

    /// <summary>
    /// A empresa em Brasília e a loja em Manaus (1 h a menos): o espelho calculado às 23h30 de Brasília, e agora 00h30 de
    /// Brasília (23h30 em Manaus, ainda o mesmo dia lá). A nuvem conta no fuso da empresa e já vê 31 dias; o caixa conta no
    /// mesmo fuso, não no da loja, e pede a liberação junto com ela.
    /// </summary>
    [Fact]
    public void Atraso_na_loja_de_outro_fuso_segue_o_dia_da_empresa_como_a_nuvem()
    {
        var calculado = new DateTimeOffset(2027, 1, 2, 2, 30, 0, TimeSpan.Zero);
        var agora = new DateTimeOffset(2027, 1, 2, 3, 30, 0, TimeSpan.Zero);
        var daEmpresa = Estimativa(saldoVencido: 50m, maiorAtraso: 30, calculadoEm: calculado) with { FusoEmpresa = "America/Sao_Paulo" };
        var r = Verificar(Entrada(estimativa: daEmpresa) with { Agora = agora });
        Assert.Equal(31, r.Atraso);
        Liberacao(r, MotivoRecusaCredito.Atraso);

        // A empresa em Manaus: o mesmo instante é o mesmo dia do cálculo (30, no limite, passa).
        var emManaus = daEmpresa with { FusoEmpresa = "America/Manaus" };
        Assert.True(Verificar(Entrada(estimativa: emManaus) with { Agora = agora }).Aprovado);
    }

    [Fact]
    public void Limite_zero_e_acima_do_disponivel_pedem_a_liberacao()
    {
        var r = Verificar(Entrada(estimativa: Estimativa(limite: 0m, saldoAberto: 0m)));
        Liberacao(r, MotivoRecusaCredito.SemLimite);
        Assert.Equal(VerificadorCredito.MensagemSemLimite, r.Mensagem);

        r = Verificar(Entrada(estimativa: Estimativa(limite: 300m, saldoAberto: 150m, vendas: 50m, recebimentos: 20m), valor: 150m));
        Liberacao(r, MotivoRecusaCredito.LimiteInsuficiente);
        Assert.Equal("Limite insuficiente (disponível R$ 120,00)", r.Mensagem);
        Assert.Equal(120m, r.Disponivel);

        // Exatamente o disponível passa.
        Assert.True(Verificar(Entrada(estimativa: Estimativa(limite: 300m, saldoAberto: 150m, vendas: 50m, recebimentos: 20m), valor: 120m)).Aprovado);
    }

    [Fact]
    public void Em_aberto_acima_do_limite_deixa_o_disponivel_em_zero()
    {
        var estimativa = Estimativa(limite: 100m, saldoAberto: 180m);
        Assert.Equal((180m, 0m), (estimativa.EmAberto, estimativa.Disponivel));
        Assert.Equal(0m, Estimativa(saldoAberto: 10m, recebimentos: 50m).EmAberto);
    }

    [Fact]
    public void Parcelas_fora_da_forma_recusam()
    {
        Recusa(Verificar(Entrada(parcelas: 4)), MotivoRecusaCredito.ParcelasForaDoLimite);
        Recusa(Verificar(Entrada(parcelas: 0)), MotivoRecusaCredito.ParcelasForaDoLimite);
        Recusa(Verificar(Entrada(Caderneta with { PermiteParcelar = false }, parcelas: 2)), MotivoRecusaCredito.ParcelasForaDoLimite);

        // R$ 25,00 em 3: a menor parcela (8,33) abaixo do mínimo de 10,00.
        var r = Verificar(Entrada(valor: 25m));
        Recusa(r, MotivoRecusaCredito.ParcelaAbaixoDoMinimo);
        Assert.Equal("Parcela mínima de R$ 10,00 nesta forma.", r.Mensagem);
        Assert.True(Verificar(Entrada(valor: 30m)).Aprovado);

        // O mínimo é do parcelamento (como o ERP): R$ 5,00 em 1 parcela passa; em 2 (2,50), abaixo de 10,00, recusa.
        Assert.True(Verificar(Entrada(valor: 5m, parcelas: 1)).Aprovado);
        Recusa(Verificar(Entrada(valor: 5m, parcelas: 2)), MotivoRecusaCredito.ParcelaAbaixoDoMinimo);
    }

    [Fact]
    public void Sem_conexao_com_a_exigencia_ligada_recusa()
    {
        Assert.True(Verificar(Entrada(online: false)).Aprovado);
        Recusa(Verificar(Entrada(online: false, exigeOnline: true)), MotivoRecusaCredito.ExigeOnline);
        Assert.True(Verificar(Entrada(online: true, exigeOnline: true)).Aprovado);
    }

    [Fact]
    public void Senha_do_cliente_exigida()
    {
        Assert.True(Verificar(Entrada(exigeSenha: true, senha: SituacaoSenhaCliente.Conferida)).Aprovado);
        Recusa(Verificar(Entrada(exigeSenha: true, senha: SituacaoSenhaCliente.Pendente)), MotivoRecusaCredito.SenhaPendente);
        Recusa(Verificar(Entrada(exigeSenha: true, senha: SituacaoSenhaCliente.NaoConfere)), MotivoRecusaCredito.SenhaNaoConfere);
        Recusa(Verificar(Entrada(exigeSenha: true, senha: SituacaoSenhaCliente.Bloqueada)), MotivoRecusaCredito.SenhaBloqueada);
        Liberacao(Verificar(Entrada(exigeSenha: true, senha: SituacaoSenhaCliente.SemHash)), MotivoRecusaCredito.SenhaSemHash);

        // O cadastro rápido não tem senha: sem hash, a liberação (mesmo com a situação "pendente" que a tela mandar).
        Liberacao(Verificar(Entrada(pessoa: Cliente with { CadastroLocal = true }, exigeSenha: true)), MotivoRecusaCredito.SenhaSemHash);

        // Sem a exigência, a senha não é pedida.
        Assert.True(Verificar(Entrada(senha: SituacaoSenhaCliente.NaoConfere)).Aprovado);
    }

    [Fact]
    public void Uma_liberacao_cobre_todas_e_a_recusa_seguinte_para_a_verificacao()
    {
        var atrasadoSemLimite = Estimativa(limite: 50m, saldoAberto: 40m, saldoVencido: 40m, maiorAtraso: 60);
        Liberacao(Verificar(Entrada(estimativa: atrasadoSemLimite, exigeSenha: true, senha: SituacaoSenhaCliente.SemHash)),
            MotivoRecusaCredito.Atraso, MotivoRecusaCredito.LimiteInsuficiente, MotivoRecusaCredito.SenhaSemHash);

        var r = Verificar(Entrada(estimativa: atrasadoSemLimite, online: false, exigeOnline: true));
        Assert.Equal(
            [MotivoRecusaCredito.Atraso, MotivoRecusaCredito.LimiteInsuficiente, MotivoRecusaCredito.ExigeOnline],
            r.Falhas.Select(f => f.Codigo));
        Recusa(r, MotivoRecusaCredito.ExigeOnline);
        Assert.Equal(VerificadorCredito.MensagemExigeOnline, r.Mensagem);
    }
}
