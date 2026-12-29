using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;
using GenesisPDV.Core.Comum;
using GenesisPDV.Data;
using GenesisPDV.Data.Convencoes;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Manutencao;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Protocolo;
using GenesisPDV.Sync.Relogio;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.Sync.Pull;

/// <summary>Resultado da aplicação de uma página do pull.</summary>
/// <param name="Recebidas">Alterações da página.</param>
/// <param name="Gravadas">Linhas inseridas ou substituídas (versão maior que a local).</param>
/// <param name="Ignoradas">Tabela desconhecida, sem chave ou versão não maior que a local.</param>
/// <param name="PessoasPurgadas">Pessoas que deixaram de ser relevantes e saíram do espelho (MD 3.5.4).</param>
public sealed record ResultadoPagina(int Recebidas, int Gravadas, int Ignoradas, int PessoasPurgadas);

/// <summary>
/// Aplicação local de uma página do <c>/sync/pull</c> (SYNC 6.10; PDV 30.3). A página inteira e o cursor do fluxo
/// (<c>estado_sincronizacao</c>) vão num commit só: queda no meio = a mesma página de novo (o upsert é idempotente) e o
/// cursor nunca passa de uma página não gravada (6.6).
/// <list type="bullet">
/// <item>SQL em lote gerado do <see cref="EsquemaNuvem"/>: <c>insert … on conflict(&lt;chave&gt;) do update set … where
/// excluded.versao &gt; versao</c> (a nuvem vence, mas só com versão mais nova); um comando preparado por tabela e
/// conjunto de colunas.</item>
/// <item>Tabela desconhecida (app mais velho que a API, ou sem espelho local) é ignorada com log, sem travar o cursor;
/// coluna desconhecida também. Coluna conhecida ausente mantém o valor local (fica fora do <c>update</c>).</item>
/// <item>Decimal chega em texto e é gravado como INTEGER na escala da coluna (<see cref="ConversorLinha"/>).</item>
/// <item><c>criado_localmente</c> é só local: o valor que vier na linha é ignorado, e a versão da nuvem que substitui a
/// linha grava <c>0</c> (MD 4.2: a linha criada no caixa passa a ser a da nuvem).</item>
/// <item>Relevância de pessoa excluída (MD 3.5.4): sem outra relevância ativa nem venda/evento local em curso, a pessoa e
/// as filhas saem do espelho (exceção à regra 6.4.4); quando só sobra <c>funcionario</c>, saem telefones e endereços
/// (D19). A purga adiada pelo trabalho em curso é reavaliada a cada ciclo, na última página do fluxo <c>pessoas</c>
/// (<see cref="PessoasSemRelevanciaAsync"/>): a relevância excluída desce uma vez só.</item>
/// <item>Janelas por tempo (F3-B7; D90): na última página de <c>pessoas</c> saem os vales fora da janela e na de
/// <c>operacao</c> o status de venda com mais de 90 dias (<see cref="PurgaJanelas"/>): quem sai pelo relógio não desce. A
/// hora da purga é a corrigida pelo desvio para a nuvem (<c>relogioNuvem</c>, SYNC 12.3), porque o filtro da
/// API corta pelo <c>now()</c> de lá; sem amostra confiável, a purga espera o ciclo seguinte. O fluxo parado por mais
/// tempo que a janela recarrega a tabela do zero (<see cref="RecarregarJanelaSeParadoAsync"/>).</item>
/// <item>Coluna gerada na nuvem (<c>orcamentos.valido_ate</c>) não é gravada: o SQLite a calcula.</item>
/// <item>Índice da pesquisa F2 (F2-B36, <see cref="IndiceBuscaProdutos"/>): o texto dos produtos gravados e dos produtos
/// das marcas e categorias gravadas é recalculado na mesma transação, sob um <c>SAVEPOINT</c> (a falha desfaz só o índice
/// e marca a reconstrução, que o próprio pull tenta de novo a cada <see cref="IntervaloReconstrucaoIndice"/>).</item>
/// </list>
/// A linha adiada por evento local pendente (MD 4.4.12; SYNC 6.10; F3-B46): a linha de <c>vales</c> cujo vale tem evento
/// local ainda não confirmado nem descartado (o próprio agregado ou um movimento de <c>movimentos_vale</c> que o cita) vai
/// para <c>alteracoes_adiadas</c>, só a mais nova, e não toca o espelho; no começo de cada página, as adiadas cujo evento
/// já foi confirmado ou descartado passam pelo mesmo upsert (só se ainda forem mais novas que a local) e saem, na mesma
/// transação. Desde o F3-B63, também as de <c>orcamentos</c> e <c>itens_orcamento</c> do orçamento com o
/// <c>orcamento.criado_no_caixa</c> ou o <c>orcamento.convertido</c> local pendente (a conversão local não se desfaz).
/// As comandas entram na fase delas.
/// </summary>
/// <param name="relogio">Relógio do SO: hora do cursor (<c>ultimo_pull_em</c>) e intervalos locais.</param>
/// <param name="relogioNuvem">Relógio corrigido pelo desvio para a nuvem, só para as janelas por tempo; nulo (testes e
/// bancos de versões anteriores) = <paramref name="relogio"/>.</param>
public sealed class AplicadorPull(FabricaPdvDb fabrica, IRelogio relogio, ILogger<AplicadorPull> log, RelogioSync? relogioNuvem = null)
{
    private const string ColunaVersao = "versao";
    private const string ColunaCriadoLocalmente = "criado_localmente";

    /// <summary>Situações do evento que ainda vai subir e seguram a purga da pessoa (MD 3.5.4); constantes, nunca da rede.</summary>
    private static readonly string EmCurso = string.Join(", ",
        new[] { StatusEventoSaida.Pendente, StatusEventoSaida.Enviando, StatusEventoSaida.ErroTemporario }.Select(s => $"'{s}'"));

    /// <summary>Filhas que descem pela relevância da pessoa (fluxo <c>pessoas</c>, MD 6.2).</summary>
    private static readonly string[] FilhasPessoa =
    [
        "pessoas_categorias", "pessoas_enderecos", "pessoas_telefones", "saldos_credito_pessoas", "parcelas_credito_pessoas",
        "saldos_vasilhame_pessoas",
    ];

    /// <summary>
    /// O evento local do vale ainda pendente (SYNC 6.10): a subir ou recusado e não descartado no ERP; o do próprio
    /// agregado (os <c>vale.*</c>) ou o que leva um movimento dele (a venda, o cancelamento, a troca). <c>$id</c> é o vale.
    /// </summary>
    private static readonly string ValePendenteSql = $"""
        select exists (select 1 from eventos_saida e where e.agregado_id = $id and {Pendente("e")})
            or exists (select 1 from movimentos_vale m join eventos_saida e on e.id = m.evento_id where m.vale_id = $id and {Pendente("e")})
        """;

    /// <summary>
    /// O evento local do orçamento ainda pendente (F3-B63; SYNC 6.10): o <c>orcamento.criado_no_caixa</c> ou o
    /// <c>orcamento.convertido</c> (os dois com o agregado <c>orcamento</c>). <c>$id</c> é o orçamento.
    /// </summary>
    private static readonly string OrcamentoPendenteSql = $"""
        select exists (select 1 from eventos_saida e where e.agregado_tipo = 'orcamento' and e.agregado_id = $id and {Pendente("e")})
        """;

    /// <summary>
    /// Tabelas cuja linha o pull adia enquanto o agregado tem evento local pendente (MD 4.4.12; F3-B46, F3-B63): a coluna
    /// da linha que dá o agregado (o próprio <c>id</c>, ou o <c>orcamento_id</c> do item) e a consulta da pendência.
    /// </summary>
    private static readonly Dictionary<string, (string ColunaAgregado, string PendenteSql)> TabelasComAdiamento = new(StringComparer.Ordinal)
    {
        ["vales"] = ("id", ValePendenteSql),
        ["orcamentos"] = ("id", OrcamentoPendenteSql),
        ["itens_orcamento"] = ("orcamento_id", OrcamentoPendenteSql),
    };

    private static string Pendente(string e) =>
        $"({e}.status in ('{StatusEventoSaida.Pendente}', '{StatusEventoSaida.Enviando}', '{StatusEventoSaida.ErroTemporario}') " +
        $"or ({e}.status = '{StatusEventoSaida.Rejeitado}' " +
        $"and coalesce(case when json_valid({e}.resultado) then json_extract({e}.resultado, '$.descartado') end, 0) <> 1))";

    /// <summary>Tabela com janela por tempo de cada fluxo (D90; MD 6.2): purgada na última página, recarregada no fluxo parado.</summary>
    private static readonly Dictionary<string, string> TabelaComJanela = new(StringComparer.Ordinal)
    {
        [FluxosSync.Pessoas] = "vales",
        [FluxosSync.Operacao] = "vendas_status_pdv",
    };

    /// <summary>Intervalo mínimo entre as tentativas de reconstruir o índice da pesquisa durante o pull (F2-B36).</summary>
    public static readonly TimeSpan IntervaloReconstrucaoIndice = TimeSpan.FromMinutes(15);

    private readonly ConcurrentDictionary<string, IReadOnlyDictionary<string, ColunaLocal>> _colunasLocais = new(StringComparer.Ordinal);

    private DateTimeOffset _proximaReconstrucaoIndice = DateTimeOffset.MinValue;

    private sealed record ColunaLocal(string Nome, bool NotNull, bool TemPadrao);

    /// <summary>
    /// Aplica a página e avança o cursor do fluxo na mesma transação. <paramref name="cargaInicial"/> usa
    /// <c>synchronous=NORMAL</c> (SYNC 6.9: antes da primeira venda); fora dela, <c>FULL</c>. <paramref name="concluirCarga"/>
    /// marca <c>carga_inicial_concluida</c> no mesmo commit da última página.
    /// </summary>
    public async Task<ResultadoPagina> AplicarAsync(RespostaPull pagina, bool cargaInicial = false, bool concluirCarga = false, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(pagina);
        await using var conexao = new SqliteConnection(fabrica.StringConexao);
        await conexao.OpenAsync(ct);
        await ExecutarAsync(conexao, null, $"{PragmasSqlite.Comando} PRAGMA synchronous={(cargaInicial ? "NORMAL" : "FULL")};", ct);
        await using var tx = (SqliteTransaction)await conexao.BeginTransactionAsync(ct);
        var resultado = await AplicarAsync(conexao, tx, pagina, ct);
        await AtualizarCursorAsync(conexao, tx, pagina, concluirCarga, ct);
        await tx.CommitAsync(ct);
        await ReconstruirIndiceSePendenteAsync(conexao, ct);
        return resultado;
    }

    /// <summary>
    /// Índice da pesquisa com a reconstrução pendente ou a estrutura ausente (F2-B36): refaz, em lotes curtos, sem esperar
    /// a próxima abertura do caixa — no máximo uma tentativa a cada <see cref="IntervaloReconstrucaoIndice"/>. A falha só
    /// vai ao log: o pull e a venda seguem, e a pesquisa continua em memória.
    /// </summary>
    private async Task ReconstruirIndiceSePendenteAsync(SqliteConnection conexao, CancellationToken ct)
    {
        if (relogio.Agora < _proximaReconstrucaoIndice)
        {
            return;
        }

        try
        {
            if (await IndiceBuscaProdutos.ProntoAsync(conexao, null, ct))
            {
                return;
            }

            _proximaReconstrucaoIndice = relogio.Agora + IntervaloReconstrucaoIndice;
            var r = await IndiceBuscaProdutos.GarantirAsync(fabrica.StringConexao, relogio.Agora, ct);
            log.LogInformation("Índice da pesquisa reconstruído durante o pull ({Motivo}): {Produtos} produtos", r.Motivo, r.Produtos);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            _proximaReconstrucaoIndice = relogio.Agora + IntervaloReconstrucaoIndice;
            log.LogWarning(e, "Índice da pesquisa: reconstrução falhou ({Erro}); a pesquisa segue em memória", e.Message);
        }
    }

    /// <summary>
    /// Falha do pull (rede, API): grava o erro e a hora da tentativa; o cursor fica onde está (SYNC 6.5). Com
    /// <paramref name="ressincronizar"/>, marca o fluxo para refazer do zero (SYNC 6.3: teto menor que o cursor).
    /// </summary>
    public async Task RegistrarErroAsync(string fluxo, string erro, CancellationToken ct = default, bool ressincronizar = false)
    {
        await using var conexao = new SqliteConnection(fabrica.StringConexao);
        await conexao.OpenAsync(ct);
        await using var cmd = conexao.CreateCommand();
        cmd.CommandText = "update estado_sincronizacao set ultimo_pull_em = $agora, ultimo_erro = $erro, "
            + "ressincronizar = max(ressincronizar, $ressincronizar) where fluxo = $fluxo";
        cmd.Parameters.AddWithValue("$agora", DataHoraUtcTexto.Formatar(relogio.Agora));
        cmd.Parameters.AddWithValue("$erro", erro.Length > 500 ? erro[..500] : erro);
        cmd.Parameters.AddWithValue("$ressincronizar", ressincronizar ? 1 : 0);
        cmd.Parameters.AddWithValue("$fluxo", fluxo);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    /// <summary>
    /// Os ids das linhas com evento local pendente (F3-B71): nas tabelas sem adiamento, a linha que o caixa mudou e ainda
    /// não subiu (ou que a nuvem recusou e o ERP não descartou) não perde a <c>versao</c> na ressincronização, pelo próprio
    /// agregado do evento. Constantes, nunca da rede. O <c>is not null</c> é de propósito: um nulo na lista do
    /// <c>not in</c> faria o <c>update</c> não pegar linha nenhuma.
    /// <para>
    /// Nas tabelas com adiamento (<see cref="TabelasComAdiamento"/>: vales, orçamentos e itens) a <c>versao</c> ganha a
    /// marca mesmo com evento pendente: o adiamento já segura a linha da nuvem até o evento subir, e a <c>versao</c> antiga (da
    /// nuvem de antes do backup, acima do teto restaurado) só atrapalharia: a linha da nuvem liberada depois seria
    /// recusada pelo <c>excluded.versao &gt; versao</c>, e o movimento do vale recém-confirmado, com a
    /// <c>versao_nuvem</c> baixa da nuvem restaurada, passaria por refletido (<c>RepositorioVales.Refletido</c>) sem
    /// estar no saldo do espelho (com a marca, só enquanto a linha da nuvem não chegou: decisão 143).
    /// </para>
    /// </summary>
    private static readonly string PendentesPorAgregado = $"select e.agregado_id from eventos_saida e where e.agregado_id is not null and {Pendente("e")}";

    /// <summary>
    /// A marca <c>ressincronizar = 1</c> atendida no próprio caixa (F3-B71; SYNC 6.3, 22.5; README › decisão 142): o teto
    /// da nuvem ficou abaixo do cursor (o banco da nuvem voltou de um backup), e a linha local com <c>versao</c> maior que a
    /// da nuvem restaurada nunca seria trocada (<c>excluded.versao &gt; versao</c>). Numa transação: a <c>versao</c> das
    /// tabelas espelho do fluxo vira a marca <c>-cursor</c> (o cursor de agora, negativo; a mais negativa fica, se a linha
    /// já tinha uma de antes; README › decisão 143), fora as linhas com versão 0 (as <c>criado_localmente = 1</c> e as
    /// que nunca vieram da nuvem) e, nas tabelas sem adiamento, as com evento local pendente
    /// (<see cref="PendentesPorAgregado"/>). Qualquer versão da nuvem passa da marca, e a nuvem vence quando manda a
    /// linha; até lá, o evento confirmado com <c>versao_nuvem_fim</c> até aquele cursor continua refletido na linha
    /// (<c>ConsultasVendaLocal.RefletidoNaLinha</c>): o vale que a nuvem perdeu e o saldo do produto que ela não manda
    /// de novo não contam outra vez a emissão, o uso e a venda que o caixa já tinha puxado; as linhas adiadas das tabelas do fluxo descartadas (a
    /// <c>versao</c> delas é da nuvem de antes do backup e barraria a linha restaurada no <c>AdiarAsync</c>; o pull do
    /// cursor 0 manda a linha da nuvem de novo e o adiamento a segura outra vez); e o cursor 0 sem a marca nem o erro; a
    /// ocorrência <see cref="CodigoOcorrencia.NuvemRestaurada"/> vai ao log local. O pull que vem a seguir baixa o fluxo
    /// inteiro e a nuvem vence em cada linha; nada do espelho é apagado (o cadastro que não existe mais na nuvem fica até
    /// a sombra, F3-B68). Devolve as linhas marcadas; sem a marca no fluxo, não faz nada e devolve nulo.
    /// </summary>
    public async Task<long?> AtenderRessincronizacaoAsync(string fluxo, CancellationToken ct = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(fluxo);
        await using var conexao = new SqliteConnection(fabrica.StringConexao);
        await conexao.OpenAsync(ct);
        await ExecutarAsync(conexao, null, $"{PragmasSqlite.Comando} PRAGMA synchronous=FULL;", ct);
        await using var tx = (SqliteTransaction)await conexao.BeginTransactionAsync(ct);
        long cursor;
        await using (var cmd = conexao.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "select cursor from estado_sincronizacao where fluxo = $fluxo and ressincronizar = 1";
            cmd.Parameters.AddWithValue("$fluxo", fluxo);
            if (await cmd.ExecuteScalarAsync(ct) is not long lido)
            {
                return null;
            }

            cursor = lido;
        }

        long zeradas = 0;
        var tabelasDoFluxo = new List<string>();
        foreach (var tabela in EsquemaNuvem.Tabelas.Where(t => t is { Papel: PapelTabela.Espelho } && t.Fluxo == fluxo))
        {
            tabelasDoFluxo.Add(tabela.Nome);
            var locais = await ColunasLocaisAsync(conexao, tx, tabela.Nome, ct);
            if (!locais.ContainsKey(ColunaVersao))
            {
                continue;
            }

            // `versao > -cursor`: a linha da nuvem (positiva) e a marca de uma ressincronização anterior com cursor menor; a
            // marca maior (mais negativa) e a versão 0 ficam.
            var sql = new StringBuilder($"update {Id(tabela.Nome)} set {ColunaVersao} = -$cursor where {ColunaVersao} <> 0 and {ColunaVersao} > -$cursor");
            if (locais.ContainsKey(ColunaCriadoLocalmente))
            {
                sql.Append($" and {ColunaCriadoLocalmente} = 0");
            }

            if (!TabelasComAdiamento.ContainsKey(tabela.Nome) && locais.ContainsKey("id"))
            {
                sql.Append($" and id not in ({PendentesPorAgregado})");
            }

            await using var cmd = conexao.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = sql.ToString();
            cmd.Parameters.AddWithValue("$cursor", cursor);
            zeradas += await cmd.ExecuteNonQueryAsync(ct);
        }

        long adiadasDescartadas = 0;
        if (tabelasDoFluxo.Count > 0 && (await ColunasLocaisAsync(conexao, tx, "alteracoes_adiadas", ct)).Count > 0)
        {
            await using var cmd = conexao.CreateCommand();
            cmd.Transaction = tx;
            // Os nomes vêm do EsquemaNuvem (constantes), cada um num parâmetro.
            cmd.CommandText = $"delete from alteracoes_adiadas where tabela in ({string.Join(", ", tabelasDoFluxo.Select((_, i) => $"$t{i}"))})";
            for (var i = 0; i < tabelasDoFluxo.Count; i++)
            {
                cmd.Parameters.AddWithValue($"$t{i}", tabelasDoFluxo[i]);
            }

            adiadasDescartadas = await cmd.ExecuteNonQueryAsync(ct);
        }

        await using (var cmd = conexao.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "update estado_sincronizacao set cursor = 0, ressincronizar = 0, ultimo_erro = null where fluxo = $fluxo";
            cmd.Parameters.AddWithValue("$fluxo", fluxo);
            await cmd.ExecuteNonQueryAsync(ct);
        }

        var ocorrencia = Ocorrencias.Nova(
            relogio.Agora,
            NiveisOcorrencia.Aviso,
            CodigoOcorrencia.NuvemRestaurada,
            $"A nuvem voltou de um backup: o fluxo {fluxo} baixa tudo de novo e a nuvem vence",
            new System.Text.Json.Nodes.JsonObject { ["fluxo"] = fluxo, ["cursor_anterior"] = cursor, ["linhas_zeradas"] = zeradas, ["adiadas_descartadas"] = adiadasDescartadas });
        await using (var cmd = conexao.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "insert into log_local (ocorrido_em, nivel, origem, mensagem, detalhes) values ($em, $nivel, $origem, $mensagem, $detalhes)";
            cmd.Parameters.AddWithValue("$em", DataHoraUtcTexto.Formatar(ocorrencia.OcorridoEm));
            cmd.Parameters.AddWithValue("$nivel", ocorrencia.Nivel);
            cmd.Parameters.AddWithValue("$origem", ocorrencia.Origem);
            cmd.Parameters.AddWithValue("$mensagem", ocorrencia.Mensagem);
            cmd.Parameters.AddWithValue("$detalhes", (object?)ocorrencia.Detalhes ?? DBNull.Value);
            await cmd.ExecuteNonQueryAsync(ct);
        }

        await tx.CommitAsync(ct);
        log.LogWarning(
            "Pull {Fluxo}: a marca de ressincronizar (teto da nuvem abaixo do cursor {Cursor}) atendida no caixa: {Linhas} linha(s) com a versão marcada (o cursor de antes, negativo), o fluxo baixa do cursor 0",
            fluxo, cursor, zeradas);
        return zeradas;
    }

    /// <summary>Aplica as alterações na transação de quem chama (sem tocar o cursor).</summary>
    public async Task<ResultadoPagina> AplicarAsync(SqliteConnection conexao, SqliteTransaction tx, RespostaPull pagina, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(conexao);
        ArgumentNullException.ThrowIfNull(pagina);
        var comandos = new Dictionary<string, (SqliteCommand Comando, string[] Colunas)>(StringComparer.Ordinal);
        var avisados = new HashSet<string>(StringComparer.Ordinal);
        var relevanciasExcluidas = new HashSet<string>(StringComparer.Ordinal);
        // Índice da pesquisa F2 (F2-B36): os produtos, marcas e categorias da página têm o texto recalculado no fim.
        var indice = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal)
        {
            ["produtos"] = new(StringComparer.Ordinal),
            ["marcas"] = new(StringComparer.Ordinal),
            ["categorias"] = new(StringComparer.Ordinal),
        };
        int gravadas = 0, ignoradas = 0;
        var temAdiadas = (await ColunasLocaisAsync(conexao, tx, "alteracoes_adiadas", ct)).Count > 0;
        // As adiadas liberadas (o evento confirmado ou descartado) vêm antes da página: a mesma linha mais nova na página
        // ganha pelo upsert por versão.
        var liberadas = temAdiadas ? await AdiadasLiberadasAsync(conexao, tx, ct) : [];
        try
        {
            foreach (var alt in liberadas.Concat(pagina.Alteracoes))
            {
                var tabela = EsquemaNuvem.Tabela(alt.Tabela);
                var locais = tabela is { Papel: PapelTabela.Espelho } ? await ColunasLocaisAsync(conexao, tx, alt.Tabela, ct) : null;
                if (tabela is null || locais is null || locais.Count == 0)
                {
                    if (avisados.Add(alt.Tabela))
                    {
                        log.LogWarning("Pull {Fluxo}: tabela desconhecida {Tabela} ignorada (app mais antigo que a API?)", pagina.Fluxo, alt.Tabela);
                    }

                    ignoradas++;
                    continue;
                }

                var valores = Valores(tabela, locais, alt, avisados, pagina.Fluxo);
                if (!tabela.Chave.All(valores.ContainsKey))
                {
                    log.LogWarning("Pull {Fluxo}: linha de {Tabela} sem a chave {Chave} ignorada", pagina.Fluxo, alt.Tabela, string.Join(",", tabela.Chave));
                    ignoradas++;
                    continue;
                }

                if (temAdiadas && TabelasComAdiamento.TryGetValue(alt.Tabela, out var adiamento) && valores.GetValueOrDefault("id") is string registro
                    && valores.GetValueOrDefault(adiamento.ColunaAgregado) is string agregado
                    && await AgregadoPendenteAsync(conexao, tx, adiamento.PendenteSql, agregado, ct))
                {
                    await AdiarAsync(conexao, tx, alt, registro, ct);
                    ignoradas++;
                    continue;
                }

                var assinatura = $"{alt.Tabela}|{string.Join(",", valores.Keys)}";
                if (!comandos.TryGetValue(assinatura, out var preparado))
                {
                    preparado = Preparar(conexao, tx, tabela, locais, [.. valores.Keys]);
                    comandos[assinatura] = preparado;
                }

                for (var i = 0; i < preparado.Colunas.Length; i++)
                {
                    preparado.Comando.Parameters[i].Value = valores.TryGetValue(preparado.Colunas[i], out var v)
                        ? v ?? DBNull.Value
                        : ConversorLinha.Neutro(ColunaDoEsquema(tabela, preparado.Colunas[i]));
                }

                if (await preparado.Comando.ExecuteNonQueryAsync(ct) > 0)
                {
                    gravadas++;
                    if (indice.TryGetValue(alt.Tabela, out var tocados) && valores.GetValueOrDefault("id") is string id)
                    {
                        tocados.Add(id);
                    }
                }
                else
                {
                    ignoradas++;
                }

                if (alt.Tabela == "pessoas_relevancia_loja"
                    && alt.Linha.TryGetProperty("excluido_em", out var excluido) && excluido.ValueKind != JsonValueKind.Null
                    && alt.Linha.TryGetProperty("pessoa_id", out var pessoa) && pessoa.GetString() is { } pessoaId)
                {
                    relevanciasExcluidas.Add(Guid.Parse(pessoaId).ToString("D"));
                }
            }

            // O cliente do cadastro rápido do caixa (F3-B38; MD 4.4.9) cuja pessoa definitiva chegou nesta página (pelo id,
            // pelo pessoa_id_final, pelo alias ou pelo documento) é marcado de vez, antes da purga: a pessoa que chega e
            // sai na mesma página também conta, e a linha local não volta à busca quando ela sair. Só com a coluna no
            // banco (o aplicador também roda sobre o banco de uma versão anterior nos testes de compatibilidade).
            if (pagina.Alteracoes.Any(a => a.Tabela is "pessoas" or "pessoas_aliases")
                && (await ColunasLocaisAsync(conexao, tx, "pessoas_locais", ct)).ContainsKey("no_espelho_em"))
            {
                await RepositorioPessoasLocais.MarcarNoEspelhoAsync(conexao, tx, relogio.Agora, ct);
            }

            var purgadas = 0;
            foreach (var pessoaId in relevanciasExcluidas)
            {
                purgadas += await PurgarPessoaAsync(conexao, tx, pessoaId, ct) ? 1 : 0;
            }

            // A purga é por estado, não só pela chegada da exclusão (MD 3.5.4): o cursor já passou da relevância excluída
            // da pessoa que o trabalho em curso segurou, e nada mais dela desce. Uma vez por ciclo, na última página.
            if (pagina.Fluxo == FluxosSync.Pessoas && !pagina.TemMais)
            {
                foreach (var pessoaId in await PessoasSemRelevanciaAsync(conexao, tx, ct))
                {
                    if (!relevanciasExcluidas.Contains(pessoaId))
                    {
                        purgadas += await PurgarPessoaAsync(conexao, tx, pessoaId, ct, reavaliacao: true) ? 1 : 0;
                    }
                }
            }

            // Janelas por tempo (F3-B7; D90): por estado, como a purga de pessoas, uma vez por ciclo na última página. Só
            // com o espelho no banco (o aplicador também roda sobre o banco de uma versão anterior nos testes de
            // compatibilidade; na abertura do app as migrações vêm antes). A hora é a da nuvem: o relógio do Windows
            // adiantado apagaria o que a nuvem ainda tem na janela, e a linha apagada aqui não desce de novo (a versão
            // dela não mudou); sem amostra confiável, a purga fica para o ciclo seguinte.
            var janela = TabelaComJanela.GetValueOrDefault(pagina.Fluxo);
            if (!pagina.TemMais && janela is not null && (await ColunasLocaisAsync(conexao, tx, janela, ct)).Count > 0)
            {
                var saidas = 0;
                if (HoraDaNuvem() is not { } agoraNuvem)
                {
                    log.LogDebug("Pull {Fluxo}: purga da janela de {Tabela} adiada (relógio ainda sem amostra da nuvem)", pagina.Fluxo, janela);
                }
                else
                {
                    saidas = janela == "vales"
                        ? await PurgaJanelas.PurgarValesAsync(conexao, tx, agoraNuvem, ct)
                        : await PurgaJanelas.PurgarStatusVendasAsync(conexao, tx, agoraNuvem, ct);
                }

                if (saidas > 0)
                {
                    log.LogInformation("Pull {Fluxo}: {Linhas} linha(s) de {Tabela} saíram da janela de {Dias} dias e do espelho local",
                        pagina.Fluxo, saidas, janela, PurgaJanelas.DiasJanela);
                }
            }

            // Sob um SAVEPOINT: a falha do índice (FTS5 corrompida) desfaz só ele e marca a reconstrução; a página e o
            // cursor seguem, e a pesquisa passa à busca em memória até a reconstrução.
            if (await IndiceBuscaProdutos.AtualizarAsync(conexao, tx, indice["produtos"], indice["marcas"], indice["categorias"], relogio.Agora, ct) is { } falha)
            {
                log.LogWarning(falha, "Pull {Fluxo}: índice da pesquisa não atualizado ({Erro}); reconstrução marcada, a pesquisa segue em memória",
                    pagina.Fluxo, falha.Message);
            }

            return new ResultadoPagina(pagina.Alteracoes.Count + liberadas.Count, gravadas, ignoradas, purgadas);
        }
        finally
        {
            foreach (var (comando, _) in comandos.Values)
            {
                await comando.DisposeAsync();
            }
        }
    }

    /// <summary>
    /// O agregado tem evento local pendente (<see cref="ValePendenteSql"/>, <see cref="OrcamentoPendenteSql"/>): a linha que
    /// desce fica adiada.
    /// </summary>
    private static async Task<bool> AgregadoPendenteAsync(SqliteConnection conexao, SqliteTransaction tx, string pendenteSql, string agregadoId, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = pendenteSql;
        cmd.Parameters.AddWithValue("$id", agregadoId);
        return Convert.ToInt64(await cmd.ExecuteScalarAsync(ct), System.Globalization.CultureInfo.InvariantCulture) != 0;
    }

    /// <summary>Guarda a linha adiada (MD 4.4.12): só a alteração mais nova por <c>(tabela, registro_id)</c>.</summary>
    private async Task AdiarAsync(SqliteConnection conexao, SqliteTransaction tx, AlteracaoPull alt, string registro, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = """
            insert into alteracoes_adiadas (tabela, registro_id, versao, linha, criado_em) values ($tabela, $registro, $versao, $linha, $agora)
            on conflict (tabela, registro_id) do update set versao = excluded.versao, linha = excluded.linha, criado_em = excluded.criado_em
             where excluded.versao > alteracoes_adiadas.versao
            """;
        cmd.Parameters.AddWithValue("$tabela", alt.Tabela);
        cmd.Parameters.AddWithValue("$registro", registro);
        cmd.Parameters.AddWithValue("$versao", alt.Versao);
        cmd.Parameters.AddWithValue("$linha", alt.Linha.GetRawText());
        cmd.Parameters.AddWithValue("$agora", DataHoraUtcTexto.Formatar(relogio.Agora));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static string? ColunaTexto(JsonElement linha, string coluna) =>
        linha.TryGetProperty(coluna, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    /// <summary>
    /// As linhas adiadas cujo vale já não tem evento pendente (confirmado ou descartado): saem da tabela e voltam como
    /// alterações do pull, na transação da página (o upsert só aplica a que ainda é mais nova que a local).
    /// </summary>
    private static async Task<List<AlteracaoPull>> AdiadasLiberadasAsync(SqliteConnection conexao, SqliteTransaction tx, CancellationToken ct)
    {
        var adiadas = new List<(string Tabela, string Registro, long Versao, string Linha)>();
        await using (var cmd = conexao.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "select tabela, registro_id, versao, linha from alteracoes_adiadas order by criado_em";
            await using var leitor = await cmd.ExecuteReaderAsync(ct);
            while (await leitor.ReadAsync(ct))
            {
                adiadas.Add((leitor.GetString(0), leitor.GetString(1), leitor.GetInt64(2), leitor.GetString(3)));
            }
        }

        var liberadas = new List<AlteracaoPull>();
        foreach (var a in adiadas)
        {
            using var doc = JsonDocument.Parse(a.Linha);
            if (TabelasComAdiamento.TryGetValue(a.Tabela, out var adiamento)
                && (adiamento.ColunaAgregado == "id" ? a.Registro : ColunaTexto(doc.RootElement, adiamento.ColunaAgregado)) is string agregado
                && await AgregadoPendenteAsync(conexao, tx, adiamento.PendenteSql, agregado, ct))
            {
                continue;
            }

            liberadas.Add(new AlteracaoPull(a.Tabela, a.Versao, doc.RootElement.Clone()));
            await using var apagar = conexao.CreateCommand();
            apagar.Transaction = tx;
            apagar.CommandText = "delete from alteracoes_adiadas where tabela = $tabela and registro_id = $registro";
            apagar.Parameters.AddWithValue("$tabela", a.Tabela);
            apagar.Parameters.AddWithValue("$registro", a.Registro);
            await apagar.ExecuteNonQueryAsync(ct);
        }

        return liberadas;
    }

    /// <summary>Colunas da linha que existem no espelho local, já convertidas; <c>versao</c> = a da alteração.</summary>
    private Dictionary<string, object?> Valores(
        TabelaEsquema tabela,
        IReadOnlyDictionary<string, ColunaLocal> locais,
        AlteracaoPull alt,
        HashSet<string> avisados,
        string fluxo)
    {
        var valores = new Dictionary<string, object?>(StringComparer.Ordinal);
        if (alt.Linha.ValueKind != JsonValueKind.Object)
        {
            return valores;
        }

        foreach (var propriedade in alt.Linha.EnumerateObject())
        {
            // `criado_localmente` é só do PDV (MD 4.2): nunca vem da nuvem, e se viesse não seria aplicado (o upsert
            // grava a constante, ver Preparar).
            if (!locais.ContainsKey(propriedade.Name) || propriedade.Name == ColunaCriadoLocalmente)
            {
                // Coluna gerada na nuvem e aqui (`orcamentos.valido_ate`, F3-B7): o `pragma table_info` não a lista e o
                // SQLite a calcula (recusaria o valor); não é coluna desconhecida.
                if (tabela.Colunas.FirstOrDefault(c => c.Nome == propriedade.Name) is { Gerada: true })
                {
                    continue;
                }

                if (avisados.Add($"{alt.Tabela}.{propriedade.Name}"))
                {
                    log.LogInformation("Pull {Fluxo}: coluna desconhecida {Tabela}.{Coluna} ignorada", fluxo, alt.Tabela, propriedade.Name);
                }

                continue;
            }

            valores[propriedade.Name] = ConversorLinha.Converter(ColunaDoEsquema(tabela, propriedade.Name), propriedade.Value);
        }

        if (locais.ContainsKey(ColunaVersao))
        {
            valores[ColunaVersao] = alt.Versao;
        }

        return valores;
    }

    /// <summary>
    /// Coluna da nuvem (os campos calculados do pull, como <c>foto_url</c>, estão no Esquema.g.cs como projetados desde o
    /// F2-B45); uma coluna só local é texto.
    /// </summary>
    private static ColunaEsquema ColunaDoEsquema(TabelaEsquema tabela, string nome) =>
        tabela.Colunas.FirstOrDefault(c => c.Nome == nome) ?? new ColunaEsquema(nome, "text", typeof(string), Nulo: true, Escala: null);

    /// <summary>
    /// <c>insert</c> com as colunas presentes mais as <c>NOT NULL</c> sem padrão que faltaram (valor neutro, só na linha
    /// nova); o <c>update</c> só com as presentes, então a coluna ausente mantém o valor local. Quando a versão da nuvem
    /// substitui a linha, <c>criado_localmente</c> vai a <c>0</c> (MD 4.2); na linha nova fica o padrão, também 0.
    /// </summary>
    private static (SqliteCommand Comando, string[] Colunas) Preparar(
        SqliteConnection conexao,
        SqliteTransaction tx,
        TabelaEsquema tabela,
        IReadOnlyDictionary<string, ColunaLocal> locais,
        string[] presentes)
    {
        var faltando = locais.Values
            .Where(c => c.NotNull && !c.TemPadrao && !presentes.Contains(c.Nome))
            .Select(c => c.Nome);
        string[] colunas = [.. presentes, .. faltando];
        var atualizar = presentes.Where(c => !tabela.Chave.Contains(c)).Select(c => $"{Id(c)} = excluded.{Id(c)}").ToList();
        if (locais.ContainsKey(ColunaCriadoLocalmente))
        {
            atualizar.Add($"{Id(ColunaCriadoLocalmente)} = 0");
        }

        var sql = new StringBuilder()
            .Append("insert into ").Append(Id(tabela.Nome)).Append(" (").AppendJoin(", ", colunas.Select(Id)).Append(") values (")
            .AppendJoin(", ", colunas.Select((_, i) => $"$p{i}")).Append(") on conflict (")
            .AppendJoin(", ", tabela.Chave.Select(Id)).Append(") do update set ")
            .AppendJoin(", ", atualizar)
            .Append(" where excluded.").Append(Id(ColunaVersao)).Append(" > ").Append(Id(tabela.Nome)).Append('.').Append(Id(ColunaVersao));
        var comando = conexao.CreateCommand();
        comando.Transaction = tx;
        comando.CommandText = sql.ToString();
        for (var i = 0; i < colunas.Length; i++)
        {
            comando.Parameters.Add(new SqliteParameter($"$p{i}", DBNull.Value));
        }

        comando.Prepare();
        return (comando, colunas);
    }

    /// <summary>
    /// Hora das janelas por tempo: a corrigida pelo desvio para a nuvem (SYNC 12.3), a referência do <c>now()</c> que corta
    /// a janela na API. Sem amostra confiável neste boot (<c>relogio_confiavel = false</c>), nula; sem o relógio da nuvem
    /// (testes, bancos de versões anteriores), a do SO.
    /// </summary>
    private DateTimeOffset? HoraDaNuvem() => relogioNuvem switch
    {
        null => relogio.Agora,
        { Confiavel: true } r => r.Agora,
        _ => null,
    };

    /// <summary>
    /// Fluxo parado por mais tempo que a janela (F3-B7; SYNC 6.8; README do PDV › decisão 99): sem pull com sucesso há
    /// mais de <c>DiasJanela − MargemRecargaDias</c> dias (ou nunca, com o cursor já andado), a mudança que tirou uma linha
    /// da janela enquanto o caixa estava parado já envelheceu e não desce mais — o vale cancelado no ERP continuaria
    /// "ativo" aqui. Apaga a cópia da tabela com janela do fluxo (<see cref="PurgaJanelas.DescartarCopiaAsync"/>) e volta
    /// o cursor a 0 na mesma transação; a descida que vem a seguir traz de novo o que está na janela (as outras tabelas do
    /// fluxo passam pelo upsert por versão sem mudar). A idade é a maior entre o relógio do SO, que gravou a hora do
    /// último pull, e o corrigido. Chamado antes do pull do fluxo; devolve se recarregou.
    /// </summary>
    public async Task<bool> RecarregarJanelaSeParadoAsync(string fluxo, CancellationToken ct = default)
    {
        if (TabelaComJanela.GetValueOrDefault(fluxo) is not { } tabela)
        {
            return false;
        }

        await using var conexao = new SqliteConnection(fabrica.StringConexao);
        await conexao.OpenAsync(ct);
        await ExecutarAsync(conexao, null, $"{PragmasSqlite.Comando} PRAGMA synchronous=FULL;", ct);
        await using var tx = (SqliteTransaction)await conexao.BeginTransactionAsync(ct);
        if ((await ColunasLocaisAsync(conexao, tx, tabela, ct)).Count == 0)
        {
            return false;
        }

        long cursor;
        string? ultimoSucesso;
        await using (var cmd = conexao.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "select cursor, ultimo_pull_sucesso_em from estado_sincronizacao where fluxo = $fluxo";
            cmd.Parameters.AddWithValue("$fluxo", fluxo);
            await using var leitor = await cmd.ExecuteReaderAsync(ct);
            if (!await leitor.ReadAsync(ct))
            {
                return false;
            }

            cursor = leitor.GetInt64(0);
            ultimoSucesso = leitor.IsDBNull(1) ? null : leitor.GetString(1);
        }

        if (cursor == 0)
        {
            return false;
        }

        var limite = TimeSpan.FromDays(PurgaJanelas.DiasJanela - PurgaJanelas.MargemRecargaDias);
        var agora = relogioNuvem is { Confiavel: true } r && r.Agora > relogio.Agora ? r.Agora : relogio.Agora;
        if (ultimoSucesso is not null && agora - DataHoraUtcTexto.Ler(ultimoSucesso) <= limite)
        {
            return false;
        }

        var saidas = await PurgaJanelas.DescartarCopiaAsync(conexao, tx, tabela, ct);
        await using (var cmd = conexao.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "update estado_sincronizacao set cursor = 0 where fluxo = $fluxo";
            cmd.Parameters.AddWithValue("$fluxo", fluxo);
            await cmd.ExecuteNonQueryAsync(ct);
        }

        await tx.CommitAsync(ct);
        log.LogInformation(
            "Pull {Fluxo}: sem pull com sucesso desde {Ultimo}, mais que a janela de {Dias} dias; {Linhas} linha(s) de {Tabela} saíram e o fluxo recarrega do cursor 0 (antes {Cursor})",
            fluxo, ultimoSucesso ?? "nunca", PurgaJanelas.DiasJanela, saidas, tabela, cursor);
        return true;
    }

    private async Task<IReadOnlyDictionary<string, ColunaLocal>> ColunasLocaisAsync(SqliteConnection conexao, SqliteTransaction tx, string tabela, CancellationToken ct)
    {
        if (_colunasLocais.TryGetValue(tabela, out var cache))
        {
            return cache;
        }

        var colunas = new Dictionary<string, ColunaLocal>(StringComparer.Ordinal);
        await using (var cmd = conexao.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "select name, \"notnull\", dflt_value from pragma_table_info($tabela)";
            cmd.Parameters.AddWithValue("$tabela", tabela);
            await using var leitor = await cmd.ExecuteReaderAsync(ct);
            while (await leitor.ReadAsync(ct))
            {
                var nome = leitor.GetString(0);
                colunas[nome] = new ColunaLocal(nome, leitor.GetInt64(1) == 1, !leitor.IsDBNull(2));
            }
        }

        _colunasLocais[tabela] = colunas;
        return colunas;
    }

    /// <summary>
    /// Pessoas do espelho que já tiveram relevância na loja (alguma linha excluída) e não têm nenhuma viva: as que a
    /// purga ainda não tirou. A pessoa sem nenhuma linha (o cadastro do caixa cuja relevância ainda não desceu) fica de
    /// fora. Pelo índice de <c>pessoa_id</c>; depois da purga a pessoa sai e deixa de contar.
    /// </summary>
    private static async Task<List<string>> PessoasSemRelevanciaAsync(SqliteConnection conexao, SqliteTransaction tx, CancellationToken ct)
    {
        var ids = new List<string>();
        await using var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = """
            select p.id from pessoas p
             where exists (select 1 from pessoas_relevancia_loja r where r.pessoa_id = p.id and r.excluido_em is not null)
               and not exists (select 1 from pessoas_relevancia_loja r where r.pessoa_id = p.id and r.excluido_em is null)
            """;
        await using var leitor = await cmd.ExecuteReaderAsync(ct);
        while (await leitor.ReadAsync(ct))
        {
            ids.Add(Guid.Parse(leitor.GetString(0)).ToString("D"));
        }

        return ids;
    }

    /// <summary>
    /// Pessoa cuja relevância foi excluída (MD 3.5.4): sem outra relevância ativa (o espelho só tem as da loja e as de
    /// todas) nem trabalho local em curso, sai do espelho com as filhas; se só sobrou a de funcionário, saem telefones e
    /// endereços (D19). Em curso = venda não finalizada nem cancelada da pessoa, ou evento dela ou de venda dela ainda a
    /// subir (pendente, enviando, erro temporário); o recusado em quarentena não segura (a nuvem guarda a cópia e decide
    /// no ERP). <paramref name="reavaliacao"/>: a pessoa segurada antes, conferida de novo no ciclo (o log da espera fica
    /// em debug, para não repetir a cada ciclo). Devolve se a pessoa foi purgada.
    /// </summary>
    private async Task<bool> PurgarPessoaAsync(SqliteConnection conexao, SqliteTransaction tx, string pessoaId, CancellationToken ct, bool reavaliacao = false)
    {
        var motivos = new List<string>();
        await using (var cmd = Comando(conexao, tx, "select motivo from pessoas_relevancia_loja where pessoa_id = $p and excluido_em is null", pessoaId))
        await using (var leitor = await cmd.ExecuteReaderAsync(ct))
        {
            while (await leitor.ReadAsync(ct))
            {
                motivos.Add(leitor.GetString(0));
            }
        }

        if (motivos.Count > 0)
        {
            if (motivos.All(m => m == "funcionario"))
            {
                foreach (var filha in new[] { "pessoas_telefones", "pessoas_enderecos" })
                {
                    await using var apagar = Comando(conexao, tx, $"delete from {Id(filha)} where pessoa_id = $p", pessoaId);
                    await apagar.ExecuteNonQueryAsync(ct);
                }
            }

            return false;
        }

        await using (var pendente = Comando(conexao, tx, $"""
            select exists (select 1 from vendas where cliente_id = $p and status not in ('finalizada', 'cancelada') and excluido_em is null)
                or exists (select 1 from eventos_saida e where e.status in ({EmCurso})
                           and (e.agregado_id = $p or e.agregado_id in (select v.id from vendas v where v.cliente_id = $p)))
            """, pessoaId))
        {
            if (Convert.ToInt64(await pendente.ExecuteScalarAsync(ct), System.Globalization.CultureInfo.InvariantCulture) == 1)
            {
                if (reavaliacao)
                {
                    log.LogDebug("Pessoa {Pessoa} sem relevância segue no espelho: venda ou evento local ainda em curso", pessoaId);
                }
                else
                {
                    log.LogInformation("Pessoa {Pessoa} deixou de ser relevante mas tem venda ou evento local em curso: fica no espelho até ele terminar", pessoaId);
                }

                return false;
            }
        }

        foreach (var filha in FilhasPessoa)
        {
            await using var apagar = Comando(conexao, tx, $"delete from {Id(filha)} where pessoa_id = $p", pessoaId);
            await apagar.ExecuteNonQueryAsync(ct);
        }

        await using (var apagar = Comando(conexao, tx, "delete from pessoas where id = $p", pessoaId))
        {
            await apagar.ExecuteNonQueryAsync(ct);
        }

        log.LogInformation("Pessoa {Pessoa} deixou de ser relevante para a loja e saiu do espelho local (MD 3.5.4)", pessoaId);
        return true;
    }

    private async Task AtualizarCursorAsync(SqliteConnection conexao, SqliteTransaction tx, RespostaPull pagina, bool concluirCarga, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = """
            insert into estado_sincronizacao (fluxo, cursor, carga_inicial_concluida, ultimo_pull_em, ultimo_pull_sucesso_em, linhas_recebidas, ultimo_erro, ressincronizar)
            values ($fluxo, $cursor, $concluida, $agora, $agora, $linhas, null, 0)
            on conflict (fluxo) do update set
                cursor = excluded.cursor,
                carga_inicial_concluida = max(carga_inicial_concluida, excluded.carga_inicial_concluida),
                ultimo_pull_em = excluded.ultimo_pull_em,
                ultimo_pull_sucesso_em = excluded.ultimo_pull_sucesso_em,
                linhas_recebidas = linhas_recebidas + excluded.linhas_recebidas,
                ultimo_erro = null
            """;
        cmd.Parameters.AddWithValue("$fluxo", pagina.Fluxo);
        cmd.Parameters.AddWithValue("$cursor", pagina.NovoCursor);
        cmd.Parameters.AddWithValue("$concluida", concluirCarga ? 1 : 0);
        cmd.Parameters.AddWithValue("$agora", DataHoraUtcTexto.Formatar(relogio.Agora));
        cmd.Parameters.AddWithValue("$linhas", (long)pagina.Alteracoes.Count);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static SqliteCommand Comando(SqliteConnection conexao, SqliteTransaction tx, string sql, string pessoaId)
    {
        var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = sql;
        cmd.Parameters.AddWithValue("$p", pessoaId);
        return cmd;
    }

    private static async Task ExecutarAsync(SqliteConnection conexao, SqliteTransaction? tx, string sql, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = sql;
        await cmd.ExecuteNonQueryAsync(ct);
    }

    /// <summary>Identificador entre aspas: os nomes vêm do Esquema.g.cs e do <c>pragma table_info</c>, nunca da rede.</summary>
    private static string Id(string nome) => $"\"{nome.Replace("\"", "\"\"", StringComparison.Ordinal)}\"";
}
