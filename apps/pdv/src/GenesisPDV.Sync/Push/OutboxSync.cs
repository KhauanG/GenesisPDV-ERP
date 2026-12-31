using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Outbox;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Sync.Protocolo;
using GenesisPDV.Sync.Relogio;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using F = GenesisPDV.Sync.Protocolo.FormatoProtocolo;

namespace GenesisPDV.Sync.Push;

/// <summary>
/// Um recurso da nuvem (F3-B4; SYNC 17.5): o tipo de evento e a versão cujo anúncio em <c>versoes_schema</c> libera as
/// telas e as ações de auditoria de uma onda (<see cref="GravadorOutbox.RecursoDisponivel"/>).
/// </summary>
public sealed record RecursoNuvem(string Tipo, int Versao)
{
    /// <summary>Onda R3 da Fase 3 (preço, suspensão, balança, lote): <c>venda.finalizada</c> v2, anunciada no F3-B30.</summary>
    public static RecursoNuvem OndaR3 { get; } = new("venda.finalizada", 2);

    /// <summary>Onda R4 da Fase 3, o comodato: <c>vasilhame.movimentado</c> v2, anunciado no F3-B53.</summary>
    public static RecursoNuvem ComodatoR4 { get; } = new("vasilhame.movimentado", 2);

    /// <summary>
    /// Onda R5 da Fase 3, os orçamentos (F3-B63; PDV 24): <c>orcamento.criado_no_caixa</c> v1, anunciado junto com o
    /// <c>orcamento.convertido</c> desde o F3-B65 (release R5, PDV 0.16.0). Abre o F9, o <c>ORC</c> + código e a pergunta do
    /// início da venda.
    /// </summary>
    public static RecursoNuvem OrcamentoR5 { get; } = new("orcamento.criado_no_caixa", 1);

    /// <summary>
    /// Onda R4 da Fase 3, o vale como pagamento (F3-B46; D225): <c>venda.finalizada</c> v3, anunciado no F3-B53. Libera a
    /// forma <c>vale</c> na tela de pagamento, o <c>vale_id</c> no evento e a ação <c>vale_conferencia_bloqueada</c>; sem
    /// ele a forma fica escondida e a venda sobe na v2, como antes.
    /// </summary>
    public static RecursoNuvem OndaR4 { get; } = new("venda.finalizada", 3);

    /// <summary>A troca no caixa (F3-B47): <c>troca.registrada</c> v1, anunciado no F3-B53.</summary>
    public static RecursoNuvem TrocaR4 { get; } = new("troca.registrada", 1);

    /// <summary>
    /// A emissão avulsa de vale no caixa (F11 › C; F3-B48): <c>vale.emitido</c> v1, anunciado no F3-B53. Cada operação do
    /// F11 › C abre pelo recurso do próprio tipo (<see cref="ValeUtilizadoR4"/>, <see cref="ValeCanceladoR4"/>): a API que
    /// anunciar só um deles libera só aquela operação.
    /// </summary>
    public static RecursoNuvem ValesR4 { get; } = new("vale.emitido", 1);

    /// <summary>O resgate do saldo do vale em dinheiro (F11 › C; F3-B48): <c>vale.utilizado</c> v1, anunciado no F3-B53.</summary>
    public static RecursoNuvem ValeUtilizadoR4 { get; } = new("vale.utilizado", 1);

    /// <summary>O cancelamento do vale deste terminal na sessão (F11 › C; F3-B48): <c>vale.cancelado</c> v1, anunciado no F3-B53.</summary>
    public static RecursoNuvem ValeCanceladoR4 { get; } = new("vale.cancelado", 1);
}

/// <summary>
/// Catálogos da nuvem que o <c>auditoria.registros</c> precisa respeitar: <c>ACOES_AUDITORIA</c> e
/// <c>MOTIVOS_FALHA_LOGIN</c> de <c>packages/shared/src/enums.ts</c> (o <c>CicloOnlineTests.Catalogos_do_pdv_sao_os_da_nuvem</c> lê
/// o arquivo e confere as duas listas). Ação fora do catálogo derrubaria o evento inteiro na API (<c>PAYLOAD_INVALIDO</c>), e
/// também a que está no catálogo mas só o servidor grava (<c>ACOES_AUDITORIA_SO_SERVIDOR</c>: <c>terminal_revogado</c>,
/// <c>permissoes_alteradas</c>, <c>evento_descartado</c>…; README da API › decisão 211): o PDV nunca grava uma delas no
/// <c>log_auditoria_local</c> (o <c>DescritorAuditoriaTests.Nenhuma_acao_gravada_e_reservada_ao_servidor</c> confere).
/// Desde o F3-B4 a API nova grava a ação que não conhece como <c>acao_desconhecida</c> em vez de recusar o lote, mas a
/// API antiga continua recusando: por isso as ações da Fase 3 (<see cref="AcoesAuditoriaFase3"/>) só sobem com o recurso
/// da onda delas anunciado.
/// </summary>
public static class CatalogosNuvem
{
    public static IReadOnlyList<string> AcoesAuditoria { get; } =
    [
        "criar", "editar", "excluir", "restaurar", "cancelar", "estornar", "importar", "exportar", "login", "login_negado",
        "logout", "liberacao", "permissoes_alteradas", "terminal_ativado", "gaveta_aberta", "efetivar", "movimentar",
        "converter", "conferir", "senha_alterada", "senha_redefinida", "bloqueio", "download_xml", "terminal_revogado",
        "evento_descartado", "evento_reprocessado", "lacuna_substituida", "relogio_regrediu", "acesso_suporte", "segredo_entregue",
        "token_anterior_reutilizado", "hardware_alterado", "idade_confirmada", "idade_recusada", "horario_restrito_liberado", "hash_fora_dos_limites",
        "sangria_recusada", "pix_confirmado_manual", "reimpressao", "pix_recebedor_alterado", "recalcular_saldos",
        "acao_desconhecida", "vale_conferencia_recusada", "consulta_cliente", "baixar", "transferir",
    ];

    /// <summary>
    /// <c>ACOES_AUDITORIA_FASE3</c> (F3-B3) e o recurso da onda que libera cada uma (F3-B4; README › decisão 96): a ação só
    /// sobe no lote com o recurso anunciado no último handshake (<see cref="GravadorOutbox.RecursoDisponivel"/>), e a tela
    /// que a grava abre pelo mesmo portão. Uma API anterior ao F3-B3 recusaria o lote inteiro com a ação (o
    /// <c>auditoria.registros</c> não passa pelo T13). Onda R3 (F3-B13 a B30, anúncio no F3-B30): o <c>venda.finalizada</c>
    /// v2; onda R4 (anúncio no F3-B53): o comodato, pelo <c>vasilhame.movimentado</c> v2. Padrão até a confirmação do
    /// dono; o bloco que anunciar outra versão para a ação muda aqui.
    /// </summary>
    public static IReadOnlyDictionary<string, RecursoNuvem> AcoesAuditoriaFase3 { get; } = new Dictionary<string, RecursoNuvem>(StringComparer.Ordinal)
    {
        ["preco_alterado"] = RecursoNuvem.OndaR3,
        ["tipo_preco_alterado"] = RecursoNuvem.OndaR3,
        ["acrescimo_total"] = RecursoNuvem.OndaR3,
        ["lote_vencido_liberado"] = RecursoNuvem.OndaR3,
        ["peso_digitado"] = RecursoNuvem.OndaR3,
        ["venda_suspensa"] = RecursoNuvem.OndaR3,
        ["venda_recuperada"] = RecursoNuvem.OndaR3,
        ["limite_valor_liberado"] = RecursoNuvem.OndaR3,
        ["comodato_emprestado"] = RecursoNuvem.ComodatoR4,
        ["vale_conferencia_bloqueada"] = RecursoNuvem.OndaR4,
    };

    /// <summary>
    /// As ações que o lote leva com o <c>versoes_schema</c> do último handshake: as do catálogo de sempre e as da Fase 3
    /// cujo recurso está anunciado.
    /// </summary>
    public static IReadOnlyList<string> AcoesEnviaveis(string? versoesSchema) =>
    [
        .. AcoesAuditoria,
        .. AcoesAuditoriaFase3.Where(a => GravadorOutbox.RecursoDisponivel(versoesSchema, a.Value.Tipo, a.Value.Versao)).Select(a => a.Key),
    ];

    public static IReadOnlyList<string> MotivosFalhaLogin { get; } =
    [
        "senha_invalida", "usuario_inativo", "demitido", "loja_nao_permitida", "bloqueado", "empresa_suspensa",
        "sem_acesso_pdv", "totem", "hash_fora_dos_limites",
    ];
}

/// <summary>
/// Outbox do lado do sync (SYNC 7.1, 7.3, 9.22): gera os lotes <c>auditoria.registros</c> a partir do
/// <c>log_auditoria_local</c> e monta o envelope de cada evento para o push.
/// <list type="bullet">
/// <item>Lote a cada 5 min ou 200 registros (18.2), ou já, quando forçado (desativação: tudo precisa subir antes da
/// confirmação). Só sobem as ações do catálogo da nuvem; as do caixa que não estão nele (desconto, item cancelado,
/// venda recuperada…) ficam locais: são detalhes da venda e sobem com os eventos dela na Fase 1C.</item>
/// <item><c>login</c>/<c>login_negado</c> também viram <c>logins</c> (<c>historico_logins</c>): <c>login_informado</c> vem
/// do <c>depois</c> gravado pelo login e o motivo só sai se estiver no catálogo da nuvem.</item>
/// <item>O evento (pelo <see cref="GravadorOutbox"/>, como os da venda e do caixa), a sequência <c>evento</c> e o
/// <c>log_auditoria_local.evento_id</c> dos registros vão num commit só: o mesmo registro nunca entra em dois lotes.</item>
/// </list>
/// </summary>
public sealed partial class OutboxSync(IDbContextFactory<PdvDbContext> fabrica, RelogioSync relogio, string versaoApp, ILogger<OutboxSync> log)
{
    private readonly GravadorOutbox _gravador = new(relogio, versaoApp);

    public const int RegistrosPorLote = 200;
    public const string TipoAuditoria = "auditoria.registros";
    public static readonly TimeSpan EsperaAuditoria = TimeSpan.FromMinutes(5);

    private static readonly HashSet<string> Motivos = new(CatalogosNuvem.MotivosFalhaLogin, StringComparer.Ordinal);

    /// <summary>Ações que sobem agora: as do catálogo e as da Fase 3 com o recurso anunciado (F3-B4).</summary>
    private static async Task<string[]> AcoesAsync(PdvDbContext db, CancellationToken ct) =>
        [.. CatalogosNuvem.AcoesEnviaveis(await GravadorOutbox.VersoesSchemaNuvemAsync(db, ct))];

    /// <summary>Registros do catálogo ainda sem lote.</summary>
    public async Task<int> AuditoriaPendenteAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var acoes = await AcoesAsync(db, ct);
        return await db.LogAuditoriaLocal.CountAsync(l => l.EventoId == null && acoes.Contains(l.Acao), ct);
    }

    /// <summary>
    /// Gera um lote <c>auditoria.registros</c> quando há 200 registros ou o mais antigo passou de 5 min (ou sempre, com
    /// <paramref name="forcar"/>). Devolve se gerou. Com o terminal revogado, nada é gerado.
    /// </summary>
    public async Task<bool> GerarAuditoriaAsync(bool forcar = false, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var identidade = await db.IdentidadeTerminal.AsNoTracking().FirstOrDefaultAsync(ct);
        if (identidade is null || identidade.Demonstracao || identidade.Status == StatusIdentidade.Revogado)
        {
            return false;
        }

        var acoes = await AcoesAsync(db, ct);
        var linhas = await db.LogAuditoriaLocal
            .Where(l => l.EventoId == null && acoes.Contains(l.Acao))
            .OrderBy(l => l.OcorridoEm)
            .Take(RegistrosPorLote)
            .ToListAsync(ct);
        if (linhas.Count == 0
            || (!forcar && linhas.Count < RegistrosPorLote && relogio.AgoraLocal - linhas[0].OcorridoEm < EsperaAuditoria))
        {
            return false;
        }

        var payload = Payload(linhas);
        var jcs = Jcs.Serializar(payload);
        var eventoId = IdGerador.Novo();
        // Agregado = o lote de auditoria (9.22): id próprio, como na fixture do contrato. A hora é a corrigida de agora.
        var gravado = await _gravador.GravarAsync(
            db, new EventoParaOutbox(eventoId, TipoAuditoria, 1, "auditoria", IdGerador.Novo(), relogio.Agora, jcs, Jcs.Sha256Hex(jcs)), ct);
        if (gravado.Hora.Regrediu)
        {
            log.LogWarning("Relógio regrediu: o último evento está mais de 2 min à frente da hora corrigida (SYNC 12.3)");
        }

        foreach (var linha in linhas)
        {
            linha.EventoId = eventoId;
        }

        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        log.LogInformation("Lote de auditoria {Evento} gerado: {Registros} registros (sequência {Sequencia})", eventoId, linhas.Count, gravado.Sequencia);
        return true;
    }

    /// <summary>Envelope do evento (7.3) a partir da linha do outbox; sem contexto gravado, o da identidade.</summary>
    public static EnvelopeEvento Envelope(EventoSaida e, IdentidadeTerminal identidade, string versaoApp)
    {
        ArgumentNullException.ThrowIfNull(e);
        ArgumentNullException.ThrowIfNull(identidade);
        var contexto = e.Contexto is { } c
            ? JsonSerializer.Deserialize<ContextoEvento>(c, ContratosJson.Opcoes)!
            : new ContextoEvento(identidade.LojaId, identidade.CaixaId, identidade.NumeroCaixa, null, null, versaoApp, identidade.VersaoSchemaLocal);
        using var payload = JsonDocument.Parse(e.Payload);
        return new EnvelopeEvento(
            e.Id,
            identidade.TerminalId,
            e.SequenciaTerminal,
            e.Tipo,
            e.VersaoSchema,
            e.AgregadoTipo,
            e.AgregadoId,
            Dependencias(e.Dependencias),
            F.DataHora(e.OcorridoEm),
            e.OcorridoEmLocal is { } local ? F.DataHora(local) : null,
            e.DesvioRelogioMs,
            e.RelogioConfiavel,
            e.RelogioRegrediu == true ? true : null,
            e.UsuarioId,
            contexto,
            payload.RootElement.Clone(),
            e.PayloadSha256);
    }

    /// <summary><c>dependencias</c> gravadas pelo <see cref="GravadorOutbox"/> (<c>[]</c> nos eventos anteriores à coluna).</summary>
    private static IReadOnlyList<DependenciaEvento> Dependencias(string? json) =>
        string.IsNullOrWhiteSpace(json) ? [] : JsonSerializer.Deserialize<List<DependenciaEvento>>(json, ContratosJson.Opcoes) ?? [];

    /// <summary>Payload v1 (9.22): <c>registros</c> com tudo e <c>logins</c> com as tentativas de login.</summary>
    internal static JsonObject Payload(IReadOnlyList<LogAuditoriaLocal> linhas)
    {
        var registros = new JsonArray();
        var logins = new JsonArray();
        foreach (var l in linhas)
        {
            var registro = new JsonObject
            {
                ["id"] = F.Uuid(l.Id),
                ["ocorrido_em"] = F.DataHora(l.OcorridoEm),
                ["usuario_id"] = F.Uuid(l.UsuarioId),
                ["acao"] = l.Acao,
                // O login grava sem entidade; a nuvem exige uma (é o "PDV" da fixture do contrato).
                ["entidade"] = Cortar(string.IsNullOrWhiteSpace(l.Entidade) ? "pdv" : l.Entidade, 60),
            };
            Opcional(registro, "autorizado_por_id", F.Uuid(l.AutorizadoPorId));
            Opcional(registro, "registro_id", F.Uuid(l.RegistroId));
            Opcional(registro, "localizacao", l.Localizacao is { } loc ? Cortar(loc, 60) : null);
            Opcional(registro, "descricao", l.Descricao is { } d ? Cortar(d, 2000) : null);
            Opcional(registro, "antes", Json(l.Antes));
            Opcional(registro, "depois", Depois(l));
            Opcional(registro, "sessao_caixa_id", F.Uuid(l.SessaoCaixaId));
            registros.Add(registro);
            if (l.Acao is "login" or "login_negado")
            {
                logins.Add(new JsonObject
                {
                    ["id"] = F.Uuid(l.Id),
                    ["ocorrido_em"] = F.DataHora(l.OcorridoEm),
                    ["usuario_id"] = F.Uuid(l.UsuarioId),
                    ["login_informado"] = LoginInformado(l),
                    ["sucesso"] = l.Acao == "login",
                    ["motivo_falha"] = l.Acao == "login_negado" && l.Motivo is { } m && Motivos.Contains(m) ? m : null,
                });
            }
        }

        return new JsonObject { ["registros"] = registros, ["logins"] = logins };
    }

    /// <summary>
    /// <c>depois</c> do registro. Na <c>liberacao</c> o motivo obrigatório (PDV 31.3) vai em <c>depois.motivo</c>, junto
    /// do que já houver, como na fixture da SYNC 9.22: a nuvem não tem coluna de motivo na auditoria.
    /// </summary>
    private static JsonNode? Depois(LogAuditoriaLocal l)
    {
        var depois = Json(l.Depois);
        if (l.Acao != "liberacao" || string.IsNullOrWhiteSpace(l.Motivo))
        {
            return depois;
        }

        var objeto = depois as JsonObject ?? (depois is null ? new JsonObject() : new JsonObject { ["valor"] = depois });
        objeto["motivo"] = Cortar(l.Motivo.Trim(), 255);
        return objeto;
    }

    /// <summary><c>login_informado</c> do <c>depois</c> do login; registro antigo (sem ele), o texto entre aspas da descrição.</summary>
    private static string LoginInformado(LogAuditoriaLocal l)
    {
        string? informado = null;
        if (Json(l.Depois) is JsonObject depois && depois["login_informado"] is JsonValue v && v.TryGetValue<string>(out var s))
        {
            informado = s;
        }
        else if (l.Descricao is { } d && EntreAspas().Match(d) is { Success: true } m)
        {
            informado = m.Groups[1].Value;
        }

        informado = informado?.Trim();
        return string.IsNullOrEmpty(informado) ? "(vazio)" : Cortar(informado, 60);
    }

    private static JsonNode? Json(string? texto)
    {
        if (string.IsNullOrWhiteSpace(texto))
        {
            return null;
        }

        try
        {
            return JsonNode.Parse(texto);
        }
        catch (JsonException)
        {
            return JsonValue.Create(texto);
        }
    }

    private static void Opcional(JsonObject alvo, string chave, JsonNode? valor)
    {
        if (valor is not null)
        {
            alvo[chave] = valor;
        }
    }

    private static void Opcional(JsonObject alvo, string chave, string? valor)
    {
        if (valor is not null)
        {
            alvo[chave] = valor;
        }
    }

    private static string Cortar(string texto, int maximo) => texto.Length <= maximo ? texto : texto[..maximo];

    [GeneratedRegex("'(.+)'")]
    private static partial Regex EntreAspas();
}
