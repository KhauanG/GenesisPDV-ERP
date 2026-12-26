using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Vales;

/// <summary>Por que a operação de vale avulsa não passa (a tela mostra a mensagem de <see cref="RegrasValeAvulso.Mensagem"/>).</summary>
public enum RecusaValeAvulso
{
    Nenhuma,
    ValorInvalido,
    MotivoObrigatorio,
    MotivoLongo,

    /// <summary>O vale acima de <c>pdv.vale_exige_cliente_acima</c> (&gt; 0) sem o cliente identificado.</summary>
    ClienteObrigatorio,

    /// <summary>O resgate acima do saldo do vale.</summary>
    AcimaDoSaldo,

    /// <summary>O vale cancelado, usado, expirado ou sem saldo não se resgata nem se cancela de novo.</summary>
    ValeInutilizavel,

    /// <summary>O cancelamento só do vale emitido neste terminal na sessão aberta (SYNC 9.17; F3-Q26).</summary>
    ForaDaSessao,
}

/// <summary>
/// O vale como o caixa o vê para o resgate e o cancelamento (F3-B48): o saldo (o online, o menor entre a nuvem e o
/// estimado, ou o estimado do espelho, MD 4.5), o status, a validade e de onde ele veio.
/// </summary>
/// <param name="TerminalEmissaoId">O terminal que emitiu (nulo no vale do ERP); só o do espelho o traz.</param>
/// <param name="EmitidoEm">Quando foi emitido (nulo no vale que o espelho não tem).</param>
public sealed record ValeAvulsoNoCaixa(
    Guid Id, string Codigo, string Status, decimal Saldo, DateOnly Validade, Guid? TerminalEmissaoId, DateTimeOffset? EmitidoEm)
{
    /// <summary>O mesmo vale no formato do pagamento (para a <see cref="RegrasVale.Situacao"/>).</summary>
    public ValeParaPagamento ComoPagamento() => new(Id, Codigo, Status, Saldo, Validade, null, Online: false);
}

/// <summary>
/// Regras puras das operações de vale avulsas no caixa (F11 › C; PDV 23; SYNC 9.17; Fase 3, F3-B48; F3-Q26 = A): a
/// emissão do vale-compra avulso (<c>pdv.vale.emitir</c>, o motivo, <c>pdv.vale_exige_cliente_acima</c>), o resgate do
/// saldo em dinheiro (<c>pdv.troca.devolver_dinheiro</c>; o vencido pede também <c>pdv.troca.fora_prazo</c>, como no
/// pagamento, F3-Q17) e o cancelamento do vale emitido neste terminal na sessão aberta (<c>pdv.troca.realizar</c>). Sem
/// banco e sem rede: o serviço do App junta a consulta online, o espelho, a gaveta e as chaves da loja.
/// </summary>
public static class RegrasValeAvulso
{
    /// <summary>O motivo do vale avulso e do cancelamento (<c>motivo_cancelamento</c>, texto 1..255 no contrato).</summary>
    public const int MotivoMaximo = 255;

    /// <summary>As permissões da emissão avulsa (a liberação precisa de todas as que faltam ao operador).</summary>
    public static IReadOnlyList<string> PermissoesDaEmissao() => [PermissoesPdv.ValeEmitir];

    /// <summary>As do resgate em dinheiro: a do dinheiro que sai da gaveta (D91) e, no vencido, a de fora do prazo (D88).</summary>
    public static IReadOnlyList<string> PermissoesDoResgate(bool vencido) =>
        vencido ? [PermissoesPdv.TrocaDevolverDinheiro, PermissoesPdv.TrocaForaPrazo] : [PermissoesPdv.TrocaDevolverDinheiro];

    /// <summary>As do cancelamento do vale (a mesma da troca).</summary>
    public static IReadOnlyList<string> PermissoesDoCancelamento() => [PermissoesPdv.TrocaRealizar];

    /// <summary>
    /// A emissão avulsa: o valor maior que zero com até 2 casas, o motivo (até 255) e, acima de
    /// <paramref name="exigeClienteAcima"/> (&gt; 0; 0 = nunca), o cliente identificado.
    /// </summary>
    public static RecusaValeAvulso ValidarEmissao(decimal valor, string? motivo, Guid? clienteId, decimal exigeClienteAcima)
    {
        if (valor <= 0m || !Arredondamento.CabeEm(valor, Arredondamento.CasasDinheiro))
        {
            return RecusaValeAvulso.ValorInvalido;
        }

        if (ValidarMotivo(motivo) is var recusa and not RecusaValeAvulso.Nenhuma)
        {
            return recusa;
        }

        return exigeClienteAcima > 0m && valor > exigeClienteAcima && clienteId is null ? RecusaValeAvulso.ClienteObrigatorio : RecusaValeAvulso.Nenhuma;
    }

    /// <summary>O motivo preenchido e até <see cref="MotivoMaximo"/> caracteres (depois de tirar os espaços das pontas).</summary>
    public static RecusaValeAvulso ValidarMotivo(string? motivo)
    {
        var texto = motivo?.Trim() ?? string.Empty;
        return texto.Length == 0 ? RecusaValeAvulso.MotivoObrigatorio
            : texto.Length > MotivoMaximo ? RecusaValeAvulso.MotivoLongo
            : RecusaValeAvulso.Nenhuma;
    }

    /// <summary>
    /// O resgate: o vale utilizável hoje (o vencido passa adiante, com a permissão de fora do prazo) e o valor maior que
    /// zero, com até 2 casas, no máximo o saldo.
    /// </summary>
    public static RecusaValeAvulso ValidarResgate(ValeAvulsoNoCaixa vale, decimal valor, DateOnly hoje)
    {
        ArgumentNullException.ThrowIfNull(vale);
        if (RegrasVale.Situacao(vale.ComoPagamento(), hoje) is not (SituacaoVale.Utilizavel or SituacaoVale.Vencido))
        {
            return RecusaValeAvulso.ValeInutilizavel;
        }

        if (valor <= 0m || !Arredondamento.CabeEm(valor, Arredondamento.CasasDinheiro))
        {
            return RecusaValeAvulso.ValorInvalido;
        }

        return valor > vale.Saldo ? RecusaValeAvulso.AcimaDoSaldo : RecusaValeAvulso.Nenhuma;
    }

    /// <summary>O vale vencido (com saldo e ativo): o resgate pede também <c>pdv.troca.fora_prazo</c>.</summary>
    public static bool Vencido(ValeAvulsoNoCaixa vale, DateOnly hoje)
    {
        ArgumentNullException.ThrowIfNull(vale);
        return RegrasVale.Situacao(vale.ComoPagamento(), hoje) == SituacaoVale.Vencido;
    }

    /// <summary>
    /// O cancelamento: só o vale emitido por <paramref name="terminalId"/> desde a abertura da sessão
    /// (<paramref name="aberturaSessao"/>; SYNC 9.17: só o terminal que emitiu cancela, F3-Q26) e ainda não cancelado,
    /// usado nem expirado. O vale já zerado também se cancela (sem o movimento, o contrato aceita), para tirá-lo de uso.
    /// </summary>
    public static RecusaValeAvulso ValidarCancelamento(ValeAvulsoNoCaixa vale, Guid terminalId, DateTimeOffset aberturaSessao)
    {
        ArgumentNullException.ThrowIfNull(vale);
        if (vale.TerminalEmissaoId != terminalId || vale.EmitidoEm is not { } emitido || emitido < aberturaSessao)
        {
            return RecusaValeAvulso.ForaDaSessao;
        }

        return vale.Status is StatusVale.Cancelado or StatusVale.Utilizado or StatusVale.Expirado
            ? RecusaValeAvulso.ValeInutilizavel
            : RecusaValeAvulso.Nenhuma;
    }

    /// <summary>O valor sugerido do resgate: o saldo inteiro (nunca abaixo de zero).</summary>
    public static decimal ValorSugeridoResgate(ValeAvulsoNoCaixa vale)
    {
        ArgumentNullException.ThrowIfNull(vale);
        return Math.Max(0m, vale.Saldo);
    }

    /// <summary>A mensagem da recusa para o operador.</summary>
    public static string Mensagem(RecusaValeAvulso recusa, ValeAvulsoNoCaixa? vale = null) => recusa switch
    {
        RecusaValeAvulso.ValorInvalido => "Informe um valor maior que zero, com até 2 casas decimais.",
        RecusaValeAvulso.MotivoObrigatorio => "Informe o motivo.",
        RecusaValeAvulso.MotivoLongo => $"O motivo passa de {MotivoMaximo} caracteres: resuma.",
        RecusaValeAvulso.ClienteObrigatorio => "Vale acima do limite da loja: identifique o cliente (CPF/CNPJ, nome ou código).",
        RecusaValeAvulso.AcimaDoSaldo => vale is null
            ? "O resgate passa do saldo do vale."
            : $"O vale {vale.Codigo} tem só R$ {NumeroBr.Dinheiro(vale.Saldo)} de saldo.",
        RecusaValeAvulso.ValeInutilizavel => vale is null
            ? "Vale sem saldo, cancelado, usado ou expirado."
            : RegrasVale.Situacao(vale.ComoPagamento(), DateOnly.MinValue) switch
            {
                SituacaoVale.Cancelado => $"Vale {vale.Codigo} já cancelado.",
                SituacaoVale.Usado => $"Vale {vale.Codigo} já foi usado por inteiro.",
                SituacaoVale.Expirado => $"Vale {vale.Codigo} expirado.",
                _ => $"Vale {vale.Codigo} sem saldo.",
            },
        RecusaValeAvulso.ForaDaSessao => vale is null
            ? "Só se cancela no caixa o vale emitido neste caixa na sessão aberta: os outros, pelo ERP."
            : $"O vale {vale.Codigo} não foi emitido neste caixa nesta sessão: cancele pelo ERP.",
        _ => string.Empty,
    };
}
