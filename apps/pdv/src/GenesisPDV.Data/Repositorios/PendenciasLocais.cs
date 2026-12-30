using GenesisPDV.Data.Entidades;

namespace GenesisPDV.Data.Repositorios;

/// <summary>
/// O "evento local pendente" das linhas do espelho (MD 4.2, 4.4.12; SYNC 6.10, 6.11): as consultas do adiamento do pull
/// (<c>AplicadorPull</c>, F3-B46 e F3-B63), da marca da nuvem restaurada (F3-B71) e das linhas preservadas na troca da
/// sombra (<see cref="Manutencao.SombraRessincronizacao"/>, F3-B68) são as mesmas, por isso ficam aqui. Pendente é o
/// evento a subir (pendente, enviando, erro temporário) ou o recusado que o ERP não descartou. Constantes, nunca da rede.
/// </summary>
public static class PendenciasLocais
{
    /// <summary>A condição "pendente" sobre o evento de alias <paramref name="e"/>.</summary>
    public static string Pendente(string e) =>
        $"({e}.status in ('{StatusEventoSaida.Pendente}', '{StatusEventoSaida.Enviando}', '{StatusEventoSaida.ErroTemporario}') " +
        $"or ({e}.status = '{StatusEventoSaida.Rejeitado}' " +
        $"and coalesce(case when json_valid({e}.resultado) then json_extract({e}.resultado, '$.descartado') end, 0) <> 1))";

    /// <summary>
    /// O evento local do vale ainda pendente (SYNC 6.10): o do próprio agregado (os <c>vale.*</c>) ou o que leva um
    /// movimento dele (a venda, o cancelamento, a troca). <c>$id</c> é o vale.
    /// </summary>
    public static readonly string ValePendenteSql = $"""
        select exists (select 1 from eventos_saida e where e.agregado_id = $id and {Pendente("e")})
            or exists (select 1 from movimentos_vale m join eventos_saida e on e.id = m.evento_id where m.vale_id = $id and {Pendente("e")})
        """;

    /// <summary>
    /// O evento local do orçamento ainda pendente (F3-B63; SYNC 6.10): o <c>orcamento.criado_no_caixa</c> ou o
    /// <c>orcamento.convertido</c> (os dois com o agregado <c>orcamento</c>). <c>$id</c> é o orçamento.
    /// </summary>
    public static readonly string OrcamentoPendenteSql = $"""
        select exists (select 1 from eventos_saida e where e.agregado_tipo = 'orcamento' and e.agregado_id = $id and {Pendente("e")})
        """;

    /// <summary>
    /// Tabelas cuja linha o pull adia enquanto o agregado tem evento local pendente (MD 4.4.12; F3-B46, F3-B63): a coluna
    /// da linha que dá o agregado (o próprio <c>id</c>, ou o <c>orcamento_id</c> do item) e a consulta da pendência.
    /// </summary>
    public static IReadOnlyDictionary<string, (string ColunaAgregado, string PendenteSql)> TabelasComAdiamento { get; } =
        new Dictionary<string, (string, string)>(StringComparer.Ordinal)
        {
            ["vales"] = ("id", ValePendenteSql),
            ["orcamentos"] = ("id", OrcamentoPendenteSql),
            ["itens_orcamento"] = ("orcamento_id", OrcamentoPendenteSql),
        };

    /// <summary>
    /// Os ids dos agregados com evento local pendente (F3-B71), para as tabelas sem adiamento: a linha que o caixa mudou e
    /// ainda não subiu. O <c>is not null</c> é de propósito: um nulo na lista do <c>not in</c> faria o <c>update</c> não
    /// pegar linha nenhuma.
    /// </summary>
    public static readonly string PendentesPorAgregado = $"select e.agregado_id from eventos_saida e where e.agregado_id is not null and {Pendente("e")}";

    /// <summary>Situações do evento ainda a subir (o recusado em quarentena não segura a purga da pessoa, MD 3.5.4).</summary>
    private static readonly string EmCurso = $"'{StatusEventoSaida.Pendente}', '{StatusEventoSaida.Enviando}', '{StatusEventoSaida.ErroTemporario}'";

    /// <summary>
    /// O trabalho local em curso da pessoa <paramref name="pessoa"/> (uma expressão SQL: <c>$p</c>, <c>t."id"</c>) que segura
    /// a purga dela (MD 3.5.4) e a linha dela na troca da sombra (F3-B68): venda local não finalizada nem cancelada com ela
    /// de cliente, ou evento dela ou de venda dela ainda a subir.
    /// </summary>
    public static string PessoaEmCurso(string pessoa) => $"""
        (exists (select 1 from vendas v where v.cliente_id = {pessoa} and v.status not in ('finalizada', 'cancelada') and v.excluido_em is null)
            or exists (select 1 from eventos_saida e where e.status in ({EmCurso})
                       and (e.agregado_id = {pessoa} or e.agregado_id in (select v.id from vendas v where v.cliente_id = {pessoa}))))
        """;

    /// <summary>
    /// O vale <paramref name="vale"/> (expressão SQL) num pagamento de venda local ainda em curso (não finalizada nem
    /// cancelada): segura a purga e a recarga da janela (<c>PurgaJanelas</c>) e a linha na troca da sombra.
    /// </summary>
    public static string ValeEmVendaEmCurso(string vale) => $"""
        exists (select 1 from pagamentos_venda p join vendas v on v.id = p.venda_id
                 where p.vale_id = {vale} and v.status not in ('finalizada', 'cancelada'))
        """;

    /// <summary>
    /// A consulta da pendência de <paramref name="tabela"/> como condição sobre a linha de alias <paramref name="alias"/>
    /// (a coluna do agregado no lugar do <c>$id</c>), para as tabelas com adiamento; nula nas outras.
    /// </summary>
    public static string? PendenteDaLinha(string tabela, string alias)
    {
        if (!TabelasComAdiamento.TryGetValue(tabela, out var adiamento))
        {
            return null;
        }

        return $"({adiamento.PendenteSql.Replace("$id", $"{alias}.\"{adiamento.ColunaAgregado}\"", StringComparison.Ordinal)})";
    }
}
