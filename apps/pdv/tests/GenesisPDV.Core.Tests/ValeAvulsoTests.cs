using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Vales;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// As operações de vale avulsas no caixa (F11 › C; PDV 23; SYNC 9.17; F3-B48): a emissão (o valor, o motivo, o cliente
/// acima do limite da loja), o resgate em dinheiro (o vale utilizável ou vencido, ≤ saldo), o cancelamento só do vale deste
/// terminal na sessão aberta, e as permissões de cada uma (<c>pdv.vale.emitir</c>, <c>pdv.troca.devolver_dinheiro</c> com
/// <c>pdv.troca.fora_prazo</c> no vencido, <c>pdv.troca.realizar</c>).
/// </summary>
public class ValeAvulsoTests
{
    private static readonly DateOnly Hoje = new(2026, 10, 29);
    private static readonly Guid Terminal = Guid.CreateVersion7();
    private static readonly DateTimeOffset Abertura = new(2026, 10, 29, 11, 0, 0, TimeSpan.Zero);

    private static ValeAvulsoNoCaixa Vale(
        decimal saldo = 25m, string status = StatusVale.Ativo, DateOnly? validade = null, Guid? terminal = null, DateTimeOffset? emitido = null) =>
        new(Guid.CreateVersion7(), "VC010200000080", status, saldo, validade ?? Hoje.AddDays(30), terminal ?? Terminal, emitido ?? Abertura.AddHours(1));

    [Fact]
    public void Cada_operacao_pede_a_propria_permissao()
    {
        Assert.Equal([PermissoesPdv.ValeEmitir], RegrasValeAvulso.PermissoesDaEmissao());
        Assert.Equal("pdv.vale.emitir", PermissoesPdv.ValeEmitir);
        Assert.Equal([PermissoesPdv.TrocaDevolverDinheiro], RegrasValeAvulso.PermissoesDoResgate(vencido: false));
        Assert.Equal([PermissoesPdv.TrocaDevolverDinheiro, PermissoesPdv.TrocaForaPrazo], RegrasValeAvulso.PermissoesDoResgate(vencido: true));
        Assert.Equal([PermissoesPdv.TrocaRealizar], RegrasValeAvulso.PermissoesDoCancelamento());
    }

    [Fact]
    public void Emissao_pede_valor_motivo_e_o_cliente_acima_do_limite()
    {
        var cliente = Guid.CreateVersion7();
        Assert.Equal(RecusaValeAvulso.Nenhuma, RegrasValeAvulso.ValidarEmissao(25m, "Cortesia", null, 0m));
        Assert.Equal(RecusaValeAvulso.ValorInvalido, RegrasValeAvulso.ValidarEmissao(0m, "Cortesia", null, 0m));
        Assert.Equal(RecusaValeAvulso.ValorInvalido, RegrasValeAvulso.ValidarEmissao(-1m, "Cortesia", null, 0m));
        Assert.Equal(RecusaValeAvulso.ValorInvalido, RegrasValeAvulso.ValidarEmissao(10.005m, "Cortesia", null, 0m));
        Assert.Equal(RecusaValeAvulso.MotivoObrigatorio, RegrasValeAvulso.ValidarEmissao(25m, "   ", null, 0m));
        Assert.Equal(RecusaValeAvulso.MotivoLongo, RegrasValeAvulso.ValidarEmissao(25m, new string('x', 256), null, 0m));
        Assert.Equal(RecusaValeAvulso.Nenhuma, RegrasValeAvulso.ValidarEmissao(25m, new string('x', 255), null, 0m));
        // pdv.vale_exige_cliente_acima: 0 = nunca; acima do limite, só com o cliente; no limite, ainda sem.
        Assert.Equal(RecusaValeAvulso.ClienteObrigatorio, RegrasValeAvulso.ValidarEmissao(100.01m, "Cortesia", null, 100m));
        Assert.Equal(RecusaValeAvulso.Nenhuma, RegrasValeAvulso.ValidarEmissao(100m, "Cortesia", null, 100m));
        Assert.Equal(RecusaValeAvulso.Nenhuma, RegrasValeAvulso.ValidarEmissao(500m, "Cortesia", cliente, 100m));
        Assert.Equal("Informe o motivo.", RegrasValeAvulso.Mensagem(RecusaValeAvulso.MotivoObrigatorio));
    }

    [Fact]
    public void Resgate_ate_o_saldo_do_vale_utilizavel_e_o_vencido_pede_fora_do_prazo()
    {
        var vale = Vale(25m);
        Assert.Equal(RecusaValeAvulso.Nenhuma, RegrasValeAvulso.ValidarResgate(vale, 25m, Hoje));
        Assert.Equal(RecusaValeAvulso.Nenhuma, RegrasValeAvulso.ValidarResgate(vale, 10m, Hoje));
        Assert.Equal(RecusaValeAvulso.AcimaDoSaldo, RegrasValeAvulso.ValidarResgate(vale, 25.01m, Hoje));
        Assert.Equal("O vale VC010200000080 tem só R$ 25,00 de saldo.", RegrasValeAvulso.Mensagem(RecusaValeAvulso.AcimaDoSaldo, vale));
        Assert.Equal(RecusaValeAvulso.ValorInvalido, RegrasValeAvulso.ValidarResgate(vale, 0m, Hoje));
        Assert.Equal(25m, RegrasValeAvulso.ValorSugeridoResgate(vale));
        Assert.False(RegrasValeAvulso.Vencido(vale, Hoje));

        // O vencido passa (com a permissão de fora do prazo); o cancelado e o zerado, não.
        var vencido = Vale(25m, validade: Hoje.AddDays(-1));
        Assert.True(RegrasValeAvulso.Vencido(vencido, Hoje));
        Assert.Equal(RecusaValeAvulso.Nenhuma, RegrasValeAvulso.ValidarResgate(vencido, 5m, Hoje));
        var cancelado = Vale(25m, StatusVale.Cancelado);
        Assert.Equal(RecusaValeAvulso.ValeInutilizavel, RegrasValeAvulso.ValidarResgate(cancelado, 5m, Hoje));
        Assert.Equal("Vale VC010200000080 já cancelado.", RegrasValeAvulso.Mensagem(RecusaValeAvulso.ValeInutilizavel, cancelado));
        Assert.Equal(RecusaValeAvulso.ValeInutilizavel, RegrasValeAvulso.ValidarResgate(Vale(0m), 0.01m, Hoje));
    }

    [Fact]
    public void Cancelamento_so_do_vale_deste_terminal_emitido_na_sessao_aberta()
    {
        Assert.Equal(RecusaValeAvulso.Nenhuma, RegrasValeAvulso.ValidarCancelamento(Vale(), Terminal, Abertura));
        // O zerado também se cancela (sem o movimento), para tirá-lo de uso.
        Assert.Equal(RecusaValeAvulso.Nenhuma, RegrasValeAvulso.ValidarCancelamento(Vale(0m), Terminal, Abertura));
        // Outro terminal, o vale do ERP (sem terminal) e o de uma sessão anterior: pelo ERP.
        Assert.Equal(RecusaValeAvulso.ForaDaSessao, RegrasValeAvulso.ValidarCancelamento(Vale(terminal: Guid.CreateVersion7()), Terminal, Abertura));
        Assert.Equal(RecusaValeAvulso.ForaDaSessao, RegrasValeAvulso.ValidarCancelamento(Vale() with { TerminalEmissaoId = null }, Terminal, Abertura));
        Assert.Equal(RecusaValeAvulso.ForaDaSessao, RegrasValeAvulso.ValidarCancelamento(Vale(emitido: Abertura.AddMinutes(-1)), Terminal, Abertura));
        Assert.Equal(RecusaValeAvulso.ForaDaSessao, RegrasValeAvulso.ValidarCancelamento(Vale() with { EmitidoEm = null }, Terminal, Abertura));
        // O já cancelado, usado ou expirado não se cancela de novo.
        Assert.Equal(RecusaValeAvulso.ValeInutilizavel, RegrasValeAvulso.ValidarCancelamento(Vale(status: StatusVale.Cancelado), Terminal, Abertura));
        Assert.Equal(RecusaValeAvulso.ValeInutilizavel, RegrasValeAvulso.ValidarCancelamento(Vale(status: StatusVale.Utilizado), Terminal, Abertura));
        Assert.Contains("cancele pelo ERP", RegrasValeAvulso.Mensagem(RecusaValeAvulso.ForaDaSessao, Vale()), StringComparison.Ordinal);
    }
}
