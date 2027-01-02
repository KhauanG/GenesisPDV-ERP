namespace GenesisPDV.Core.Credito;

/// <summary>
/// As chaves do crédito em vigor na loja (o espelho <c>configuracoes</c>, loja ?? empresa ?? padrão do catálogo; Fase 4,
/// F4-B26): o que a verificação, a estimativa, as parcelas da caderneta e o recebimento leem.
/// </summary>
/// <param name="DiasBloqueioAtraso"><c>financeiro.dias_bloqueio_atraso</c> (padrão 30).</param>
/// <param name="ExigeOnline"><c>pdv.crediario_exige_online</c> (padrão desligada).</param>
/// <param name="ExigeSenhaCliente"><c>pdv.crediario_exige_senha_cliente</c> (padrão desligada).</param>
/// <param name="JurosMesPct"><c>financeiro.juros_mes_pct</c> (padrão 0).</param>
/// <param name="MultaPct"><c>financeiro.multa_pct</c> (padrão 0).</param>
/// <param name="PrimeiroVencimentoDias"><c>pdv.primeiro_vencimento_dias</c> (padrão 30).</param>
/// <param name="LimitePadraoEmpresa"><c>financeiro.limite_credito_padrao</c> (padrão 0,00).</param>
/// <param name="LimitePadraoClientePdv"><c>pdv.limite_padrao_cliente_pdv</c> (padrão 0,00, D206).</param>
public sealed record ConfiguracaoCredito(
    int DiasBloqueioAtraso,
    bool ExigeOnline,
    bool ExigeSenhaCliente,
    decimal JurosMesPct,
    decimal MultaPct,
    int PrimeiroVencimentoDias,
    decimal LimitePadraoEmpresa,
    decimal LimitePadraoClientePdv)
{
    /// <summary>
    /// Os padrões do catálogo (<c>packages/shared/src/configuracoes.ts</c>), só aqui: o <c>ConsultasCreditoLocal</c> os usa
    /// na leitura, e as chaves do <c>ChavesConfiguracao</c> não repetem o valor.
    /// </summary>
    public static ConfiguracaoCredito Padrao { get; } = new(30, false, false, 0m, 0m, 30, 0m, 0m);
}
