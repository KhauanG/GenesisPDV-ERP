using System.Text.Json;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Convencoes;
using GenesisPDV.Data.Outbox;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Repositorios;

/// <summary>
/// O resultado do cadastro rápido: o cliente gravado neste caixa, ou o que já existia com o documento (PDV 14.3: o caixa
/// oferece usar o achado em vez de cadastrar de novo).
/// </summary>
/// <param name="JaExistia">O documento já estava em <c>pessoas</c> ou em <c>pessoas_locais</c>: nada foi gravado.</param>
public sealed record CadastroClienteLocal(ClienteLocal Cliente, bool JaExistia);

/// <summary>
/// O cadastro rápido de cliente no caixa (PDV 14.3; MD 4.4.9; SYNC 9.18; Fase 3, F3-B38): a linha de <c>pessoas_locais</c>
/// e o <c>pessoa.criada_no_caixa</c> (montado pela <c>FabricaEventos</c> do Sync) num commit só, pelo
/// <see cref="GravadorOutbox"/> (T13); o documento único contra <c>pessoas</c> e <c>pessoas_locais</c>; a marca
/// <c>incorporada</c> com o <c>pessoa_id_final</c> quando o resultado do evento chega (<see cref="IncorporarAsync"/>); e o
/// <c>no_espelho_em</c> quando a pessoa definitiva chega ao espelho (<see cref="MarcarNoEspelhoAsync"/>).
/// </summary>
public sealed class RepositorioPessoasLocais(IDbContextFactory<PdvDbContext> fabrica, IRelogio relogio, GravadorOutbox? gravador = null)
{
    /// <summary>O tipo do evento do cadastro rápido (SYNC 9.18).</summary>
    public const string TipoEvento = "pessoa.criada_no_caixa";

    /// <summary>O agregado do evento: a dependência que a venda do cliente local declara (SYNC 8.5).</summary>
    public const string Agregado = "pessoa";

    private readonly GravadorOutbox _gravador = gravador ?? new GravadorOutbox(new RelogioOutboxLocal(relogio));

    /// <summary>
    /// Grava o cliente e o evento num commit. O documento é conferido de novo dentro da transação: se já existe (no espelho
    /// ou num cadastro rápido anterior deste caixa), nada é gravado e volta o cliente achado.
    /// </summary>
    public async Task<CadastroClienteLocal> CadastrarAsync(PessoaLocalRegistro pessoa, EventoParaOutbox evento, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(pessoa);
        ArgumentNullException.ThrowIfNull(evento);
        if (evento.Tipo != TipoEvento || evento.AgregadoId != pessoa.Id)
        {
            throw new InvalidOperationException("O evento do cadastro rápido tem de ser o pessoa.criada_no_caixa desta pessoa.");
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        if (pessoa.CpfCnpj is { } doc && await ConsultasVendaLocal.ClientePorDocumentoAsync(db, doc, ct) is { } existente)
        {
            return new CadastroClienteLocal(existente, JaExistia: true);
        }

        pessoa.Status = StatusPessoaLocal.Pendente;
        pessoa.PessoaIdFinal = null;
        db.PessoasLocais.Add(pessoa);
        await _gravador.GravarAsync(db, evento, ct);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return new CadastroClienteLocal(new ClienteLocal(pessoa.Id, 0, pessoa.Nome, null, pessoa.CpfCnpj, Ativa: true, CadastroLocal: true), JaExistia: false);
    }

    /// <summary>
    /// O cliente é do cadastro rápido deste caixa (o id está em <c>pessoas_locais</c>, pendente ou já incorporado): a venda,
    /// o cancelamento B e o movimento de cascos dele declaram a pessoa como dependência no envelope (SYNC 8.5).
    /// </summary>
    public async Task<bool> EhLocalAsync(Guid? pessoaId, CancellationToken ct = default)
    {
        if (pessoaId is null)
        {
            return false;
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await EhLocalAsync(db, pessoaId, ct);
    }

    /// <summary>O mesmo no contexto de quem chama.</summary>
    public static async Task<bool> EhLocalAsync(PdvDbContext db, Guid? pessoaId, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        return pessoaId is { } id && await db.PessoasLocais.AsNoTracking().AnyAsync(l => l.Id == id, ct);
    }

    /// <summary>
    /// O município do endereço do cadastro rápido pelo nome e pela UF (espelho <c>municipios</c>, sem acento e sem caixa):
    /// o código IBGE que o evento leva; nulo se não existe (a tela pede para conferir a cidade).
    /// </summary>
    public async Task<int?> MunicipioAsync(string cidade, string uf, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var procurada = Comparavel(cidade);
        var daUf = await db.Set<MunicipioRegistro>().AsNoTracking()
            .Where(m => m.ExcluidoEm == null && m.Uf == uf)
            .Select(m => new { m.CodigoIbge, m.Nome })
            .ToListAsync(ct);
        return daUf.FirstOrDefault(m => Comparavel(m.Nome) == procurada)?.CodigoIbge;
    }

    /// <summary>
    /// O resultado do <c>pessoa.criada_no_caixa</c> chegou (SYNC 9.18: o push, a resolução pelo heartbeat e a reidratação):
    /// marca a linha <c>incorporada</c> com o <c>pessoa_id_final</c> do resultado, no contexto de quem chama (o mesmo
    /// commit da confirmação do evento; sem salvar). Só o evento confirmado conta. Sem o campo no resultado (uma nuvem que
    /// não o devolvesse), vale o próprio id: é o caminho "criada" (a pessoa nasce com o id local) e, se a nuvem juntou, o
    /// alias que desce no pull resolve a busca. Repetir não muda nada.
    /// </summary>
    public static async Task IncorporarAsync(PdvDbContext db, EventoSaida evento, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(evento);
        if (evento.Tipo != TipoEvento || evento.Status != StatusEventoSaida.Confirmado)
        {
            return;
        }

        var pessoa = db.PessoasLocais.Local.FirstOrDefault(l => l.Id == evento.AgregadoId)
                     ?? await db.PessoasLocais.FirstOrDefaultAsync(l => l.Id == evento.AgregadoId, ct);
        if (pessoa is null)
        {
            return;
        }

        pessoa.Status = StatusPessoaLocal.Incorporada;
        pessoa.PessoaIdFinal = PessoaIdFinal(evento.Resultado) ?? pessoa.Id;

        // A definitiva já está no espelho (a nuvem juntou com uma pessoa que já descera, ou a linha foi recriada pela
        // reidratação depois do pull): a marca vale já, no mesmo commit; senão vem com o pull que a trouxer.
        if (pessoa.NoEspelhoEm is null && (await VistasNoEspelhoAsync(db, [pessoa], ct)).Contains(pessoa.Id))
        {
            MarcarNoEspelho(pessoa, evento.ConfirmadoEm ?? DateTimeOffset.UtcNow);
        }
    }

    /// <summary>
    /// Das linhas dadas, as que já têm a pessoa definitiva viva (não excluída) no espelho (MD 4.4.9): pelo <c>id</c> local
    /// (a nuvem criou com ele), pelo <c>pessoa_id_final</c> (juntou com uma que já existia), pelo alias que desceu, ou pelo
    /// mesmo documento (uma pessoa da nuvem com o CPF passou a ser relevante para a loja antes do resultado). Nos quatro
    /// casos a linha do espelho é a mesma pessoa. A regra é a mesma do <see cref="MarcarNoEspelhoAsync"/> (em SQL, para o
    /// pull); lê o que está no contexto, então serve antes do <c>SaveChanges</c>.
    /// </summary>
    public static async Task<HashSet<Guid>> VistasNoEspelhoAsync(PdvDbContext db, IReadOnlyCollection<PessoaLocalRegistro> locais, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(locais);
        if (locais.Count == 0)
        {
            return [];
        }

        var ids = locais.Select(l => l.Id).ToList();
        var aliases = await db.Set<PessoaAliasRegistro>().AsNoTracking()
            .Where(a => a.ExcluidoEm == null && ids.Contains(a.AliasId))
            .Select(a => new { a.AliasId, a.PessoaId })
            .ToListAsync(ct);
        var candidatas = ids.Concat(locais.Where(l => l.PessoaIdFinal is not null).Select(l => l.PessoaIdFinal!.Value))
            .Concat(aliases.Select(a => a.PessoaId))
            .Distinct()
            .ToList();
        var documentos = locais.Where(l => l.CpfCnpj is not null).Select(l => l.CpfCnpj!).ToList();
        var noEspelho = await db.Pessoas.AsNoTracking()
            .Where(p => p.ExcluidoEm == null && (candidatas.Contains(p.Id) || (p.CpfCnpj != null && documentos.Contains(p.CpfCnpj))))
            .Select(p => new { p.Id, p.CpfCnpj })
            .ToListAsync(ct);
        var pessoas = noEspelho.Select(p => p.Id).ToHashSet();
        var docs = noEspelho.Where(p => p.CpfCnpj is not null).Select(p => p.CpfCnpj!).ToHashSet(StringComparer.Ordinal);
        return locais
            .Where(l => pessoas.Contains(l.Id)
                        || (l.PessoaIdFinal is { } final && pessoas.Contains(final))
                        || aliases.Any(a => a.AliasId == l.Id && pessoas.Contains(a.PessoaId))
                        || (l.CpfCnpj is { } doc && docs.Contains(doc)))
            .Select(l => l.Id)
            .ToHashSet();
    }

    /// <summary>
    /// A pessoa definitiva chegou ao espelho: marca a linha de vez (<see cref="PessoaLocalRegistro.NoEspelhoEm"/>) e tira
    /// dela os dados pessoais (documento, contato, nascimento e endereço; o evento já subiu com eles). Fica o nome, para o
    /// nome das vendas antigas que citam o id local, e o <c>pessoa_id_final</c>.
    /// </summary>
    public static void MarcarNoEspelho(PessoaLocalRegistro pessoa, DateTimeOffset quando)
    {
        ArgumentNullException.ThrowIfNull(pessoa);
        pessoa.NoEspelhoEm = quando;
        pessoa.CpfCnpj = null;
        pessoa.Ddd = null;
        pessoa.Telefone = null;
        pessoa.Email = null;
        pessoa.Nascimento = null;
        pessoa.Endereco = null;
    }

    /// <summary>
    /// O mesmo que <see cref="MarcarNoEspelho"/> para todas as linhas ainda não marcadas cuja pessoa definitiva está viva no
    /// espelho (as quatro regras de <see cref="VistasNoEspelhoAsync"/>), em SQL, na transação de quem chama: o pull, no
    /// mesmo commit da página que trouxe a pessoa ou o alias, antes da purga (a pessoa que chega e sai na mesma página
    /// também conta). Daí em diante a linha não volta à busca, mesmo que a pessoa saia do espelho (a purga da D19 ou a
    /// exclusão no ERP, D205). Devolve quantas linhas marcou.
    /// </summary>
    public static async Task<int> MarcarNoEspelhoAsync(SqliteConnection conexao, SqliteTransaction? tx, DateTimeOffset agora, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(conexao);
        await using var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = """
            update pessoas_locais
               set no_espelho_em = $agora, cpf_cnpj = null, ddd = null, telefone = null, email = null, nascimento = null,
                   endereco = null
             where no_espelho_em is null
               and exists (select 1 from pessoas p
                            where p.excluido_em is null
                              and (p.id = pessoas_locais.id
                                   or p.id = pessoas_locais.pessoa_id_final
                                   or (pessoas_locais.cpf_cnpj is not null and p.cpf_cnpj = pessoas_locais.cpf_cnpj)
                                   or p.id in (select a.pessoa_id from pessoas_aliases a
                                                where a.excluido_em is null and a.alias_id = pessoas_locais.id)))
            """;
        cmd.Parameters.AddWithValue("$agora", DataHoraUtcTexto.Formatar(agora));
        return await cmd.ExecuteNonQueryAsync(ct);
    }

    /// <summary>O <c>pessoa_id_final</c> do <c>resultado</c> (SYNC 9.18); nulo sem ele ou com um id inválido.</summary>
    public static Guid? PessoaIdFinal(string? resultado)
    {
        if (string.IsNullOrWhiteSpace(resultado))
        {
            return null;
        }

        try
        {
            using var json = JsonDocument.Parse(resultado);
            return json.RootElement.ValueKind == JsonValueKind.Object
                   && json.RootElement.TryGetProperty("pessoa_id_final", out var id)
                   && id.ValueKind == JsonValueKind.String
                   && Guid.TryParseExact(id.GetString(), "D", out var guid)
                ? guid
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static string Comparavel(string texto) =>
        string.Concat(texto.Normalize(System.Text.NormalizationForm.FormD)
                .Where(c => System.Globalization.CharUnicodeInfo.GetUnicodeCategory(c) != System.Globalization.UnicodeCategory.NonSpacingMark))
            .Trim()
            .ToUpperInvariant();
}
