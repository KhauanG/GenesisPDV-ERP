using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Vales;

/// <summary>
/// O vale como o caixa o conhece na hora de pagar (PDV 16.11; F3-B46): o da consulta online (o saldo da nuvem menos as
/// reservas, SYNC 14.4) ou o do espelho (<c>vales</c> + os movimentos ainda não refletidos, MD 4.5).
/// </summary>
/// <param name="Saldo">O saldo disponível para esta venda (o online ou o estimado).</param>
/// <param name="ConferenciaHash">O resumo dos 4 dígitos (D96); nulo no vale sem conferência.</param>
/// <param name="Online">Veio da nuvem nesta hora (a reserva foi feita); falso = o espelho do caixa, sem reserva.</param>
/// <param name="PagamentoVendaId">
/// O id do pagamento já usado na reserva online (SYNC 14.4: a reserva é por <c>pagamento_venda_id</c>, feita antes de o
/// pagamento existir); nulo = o Core gera um novo.
/// </param>
public sealed record ValeParaPagamento(
    Guid Id,
    string Codigo,
    string Status,
    decimal Saldo,
    DateOnly Validade,
    string? ConferenciaHash,
    bool Online,
    Guid? PagamentoVendaId = null)
{
    /// <summary>O saldo que sobra depois de pagar <paramref name="valor"/> (impresso no cupom, 16.11).</summary>
    public decimal SaldoRestante(decimal valor) => Saldo - valor;
}

/// <summary>
/// Os status do vale (<c>ck_vales_status</c> da migração 0029 da API, o mesmo no espelho <c>vales</c>): a consulta online e o
/// pull os mandam sem tradução.
/// </summary>
public static class StatusVale
{
    public const string Ativo = "ativo";
    public const string Utilizado = "utilizado";
    public const string Expirado = "expirado";
    public const string Cancelado = "cancelado";
}

/// <summary>Por que o vale não paga (a tela mostra a mensagem; o vencido ainda passa com a permissão ou a liberação).</summary>
public enum SituacaoVale
{
    Utilizavel,

    /// <summary>Vencido, mas com saldo e ativo: passa com <c>pdv.troca.fora_prazo</c> ou a liberação (F3-Q17; D88).</summary>
    Vencido,

    SemSaldo,
    Cancelado,
    Usado,
    Expirado,
}

/// <summary>
/// Regras puras do vale como pagamento no caixa (PDV 16.11; F3-B46; D96, D224–D229): o que pode ser pago, o limite de
/// tentativas da conferência e a mensagem de cada situação. Sem banco e sem rede: o serviço do App junta a consulta online,
/// o espelho e a tabela local <c>vales_tentativas</c>.
/// </summary>
public static class RegrasVale
{
    /// <summary>Erros seguidos nos 4 dígitos que bloqueiam o vale neste caixa (D227).</summary>
    public const int ErrosParaBloquear = 5;

    /// <summary>Quanto tempo o vale fica bloqueado depois do 5º erro, se ninguém com <c>pdv.troca.realizar</c> liberar antes.</summary>
    public static readonly TimeSpan DuracaoBloqueio = TimeSpan.FromMinutes(15);

    /// <summary>Situação do vale para pagar hoje (no fuso da empresa): o status, o saldo e a validade.</summary>
    public static SituacaoVale Situacao(ValeParaPagamento vale, DateOnly hoje)
    {
        ArgumentNullException.ThrowIfNull(vale);
        return vale.Status switch
        {
            StatusVale.Cancelado => SituacaoVale.Cancelado,
            StatusVale.Expirado => SituacaoVale.Expirado,
            _ when vale.Saldo <= 0m => vale.Status == StatusVale.Utilizado ? SituacaoVale.Usado : SituacaoVale.SemSaldo,
            _ when vale.Validade < hoje => SituacaoVale.Vencido,
            _ => SituacaoVale.Utilizavel,
        };
    }

    /// <summary>A mensagem da recusa (o vencido diz como passar).</summary>
    public static string Mensagem(SituacaoVale situacao, ValeParaPagamento vale)
    {
        ArgumentNullException.ThrowIfNull(vale);
        return situacao switch
        {
            SituacaoVale.Vencido => $"Vale {vale.Codigo} venceu em {vale.Validade:dd/MM/yyyy}: aceitar pede a permissão de troca fora do prazo ou a liberação.",
            SituacaoVale.SemSaldo => $"Vale {vale.Codigo} sem saldo.",
            SituacaoVale.Cancelado => $"Vale {vale.Codigo} cancelado: não pode pagar.",
            SituacaoVale.Usado => $"Vale {vale.Codigo} já foi usado por inteiro.",
            SituacaoVale.Expirado => $"Vale {vale.Codigo} expirado: não pode pagar.",
            _ => string.Empty,
        };
    }

    /// <summary>
    /// O valor que o vale paga nesta venda (16.11): maior que zero, até 2 casas, no máximo o saldo e o que falta, sem troco.
    /// </summary>
    public static void ValidarValor(decimal valor, decimal saldo, decimal falta)
    {
        if (valor <= 0m || !Arredondamento.CabeEm(valor, Arredondamento.CasasDinheiro))
        {
            throw new RegraNegocioException("Informe um valor maior que zero, com até 2 casas decimais.");
        }

        if (valor > saldo)
        {
            throw new RegraNegocioException($"O vale tem só R$ {NumeroBr.Dinheiro(saldo)} de saldo.");
        }

        if (valor > falta)
        {
            throw new RegraNegocioException($"O vale não dá troco: no máximo R$ {NumeroBr.Dinheiro(falta)} (o que falta).");
        }
    }

    /// <summary>O valor sugerido na tela: o menor entre o saldo e o que falta.</summary>
    public static decimal ValorSugerido(decimal saldo, decimal falta) => Math.Max(0m, Math.Min(saldo, falta));

    /// <summary>O vale está bloqueado agora pelas tentativas (o bloqueio que passou dos 15 minutos já não vale).</summary>
    public static bool Bloqueado(DateTimeOffset? bloqueadoAte, DateTimeOffset agora) => bloqueadoAte is { } ate && ate > agora;

    /// <summary>
    /// Mais um erro nos 4 dígitos (o local ou o <c>CONFERENCIA_INVALIDA</c> da nuvem, que conta igual): o 5º bloqueia por
    /// <see cref="DuracaoBloqueio"/> e zera a contagem para depois do bloqueio. O bloqueio vencido recomeça do zero.
    /// </summary>
    /// <returns>Os erros a gravar, o bloqueio a gravar e se este erro bloqueou (a auditoria <c>vale_conferencia_bloqueada</c>).</returns>
    public static (int Erros, DateTimeOffset? BloqueadoAte, bool Bloqueou) RegistrarErro(int erros, DateTimeOffset? bloqueadoAte, DateTimeOffset agora)
    {
        if (Bloqueado(bloqueadoAte, agora))
        {
            return (erros, bloqueadoAte, false);
        }

        var novos = (bloqueadoAte is null ? Math.Max(0, erros) : 0) + 1;
        return novos >= ErrosParaBloquear ? (0, agora + DuracaoBloqueio, true) : (novos, null, false);
    }

    /// <summary>Tentativas que ainda restam antes do bloqueio (para a mensagem do erro).</summary>
    public static int Restantes(int erros) => Math.Max(0, ErrosParaBloquear - erros);
}
