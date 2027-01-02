using GenesisPDV.Core.Comum;

namespace GenesisPDV.Core.Credito;

/// <summary>De onde veio o limite da estimativa (SYNC 14.1 item 3; plano da Fase 4 › Padrões, "Cliente criado no caixa").</summary>
public enum OrigemLimiteCredito
{
    /// <summary>O <c>pessoas.limite_compras</c> da pessoa.</summary>
    Pessoa,

    /// <summary>A pessoa sem limite próprio: o <c>financeiro.limite_credito_padrao</c> da empresa.</summary>
    PadraoEmpresa,

    /// <summary>O cliente cadastrado neste caixa e ainda não confirmado pela nuvem: o <c>pdv.limite_padrao_cliente_pdv</c> (D206).</summary>
    CadastroLocal,

    /// <summary>A pessoa que o caixa não conhece (nem o espelho nem o cadastro local): limite zero.</summary>
    Desconhecida,
}

/// <summary>
/// A estimativa local do crédito do cliente (MD 4.5; SYNC 14.1 itens 3 a 5; Fase 4, F4-B26):
/// <c>credito_em_aberto = saldos_credito_pessoas.saldo_aberto + Σ pagamentos a prazo não refletidos − Σ recebimentos de
/// crediário não refletidos</c> e o <c>disponivel = limite − credito_em_aberto</c>. "Refletido" é pela versão da linha do
/// saldo e pelo cursor do fluxo <c>pessoas</c> contra o evento confirmado, nunca pelo <c>calculado_em</c> (o relógio da
/// nuvem). A nuvem recalcula a verdade: aqui é só exibição e recusa no balcão.
/// </summary>
/// <param name="PessoaId">O id definitivo (o cadastro rápido incorporado e a pessoa fundida respondem pela canônica).</param>
/// <param name="LimiteProprio">O <c>limite_compras</c> da pessoa (nulo = vale o padrão).</param>
/// <param name="SaldoAberto">O <c>saldo_aberto</c> do espelho (zero sem linha).</param>
/// <param name="VendasNaoRefletidas">Os pagamentos a prazo deste caixa que a linha do saldo ainda não tem.</param>
/// <param name="RecebimentosNaoRefletidos">O principal dos recebimentos de crediário deste caixa que a linha ainda não tem.</param>
/// <param name="CalculadoEm">O <c>calculado_em</c> da linha (nulo sem linha): a base do atraso estimado.</param>
/// <param name="VersaoLinha">A <c>versao</c> da linha do saldo (zero sem linha).</param>
/// <param name="FusoEmpresa">
/// O <c>empresa.fuso_horario</c> do espelho (o padrão, Brasília, sem a linha): o fuso em que a nuvem conta o
/// <c>maior_atraso_dias</c> e o "hoje" do atraso (<c>credito-pessoas.ts</c> e <c>credito-online.ts</c>), e não o da loja,
/// porque o crédito é da pessoa em todas as lojas.
/// </param>
public sealed record EstimativaCredito(
    Guid PessoaId,
    decimal Limite,
    OrigemLimiteCredito OrigemLimite,
    decimal? LimiteProprio,
    decimal SaldoAberto,
    decimal VendasNaoRefletidas,
    decimal RecebimentosNaoRefletidos,
    decimal SaldoVencido,
    int MaiorAtrasoDias,
    DateTimeOffset? CalculadoEm,
    long VersaoLinha,
    string FusoEmpresa = DiaOperacional.FusoPadrao)
{
    /// <summary>O crédito em aberto estimado, nunca negativo (o recebimento a maior não vira limite extra).</summary>
    public decimal EmAberto => Math.Max(0m, SaldoAberto + VendasNaoRefletidas - RecebimentosNaoRefletidos);

    /// <summary>O disponível estimado (<c>limite − em aberto</c>), nunca abaixo de zero; o recebimento soma a ele.</summary>
    public decimal Disponivel => Math.Max(0m, Limite - EmAberto);

    /// <summary>
    /// O atraso estimado hoje (<see cref="AtrasoCredito.Estimado"/>): o dia do <see cref="CalculadoEm"/> e o de hoje no
    /// <see cref="FusoEmpresa"/>, o mesmo da nuvem (numa loja de outro fuso, a hora entre as duas meias-noites não muda o
    /// atraso); sem linha, zero.
    /// </summary>
    public int AtrasoEm(DateTimeOffset agora)
    {
        if (CalculadoEm is not { } calculado)
        {
            return 0;
        }

        var fuso = DiaOperacional.ObterFuso(FusoEmpresa);
        return AtrasoCredito.Estimado(MaiorAtrasoDias, SaldoVencido, DatasCredito.DiaNoFuso(calculado, fuso), DatasCredito.DiaNoFuso(agora, fuso));
    }
}
