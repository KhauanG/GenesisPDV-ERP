using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Templates;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Repositorios;

/// <summary>Cabeçalho do comprovante (PDV 19.2) e recebedor do PIX estático (16.7), dos espelhos <c>lojas</c> e <c>empresa</c>.</summary>
/// <param name="Endereco">"Rua X, 123 - Centro - Curitiba/PR", montado da loja.</param>
/// <param name="LogotipoUrl">O <c>logotipo_url</c> do espelho (a <c>cupom_mono</c>, F3-B25), nulo sem logotipo.</param>
/// <param name="LogotipoSha256">O <c>logotipo_sha256</c> do espelho, a chave do cache local de imagens.</param>
public sealed record DadosLojaVenda(
    string NomeLoja,
    string RazaoSocial,
    string? Cnpj,
    string? InscricaoEstadual,
    string? Endereco,
    string? Telefone,
    string? FraseRodape,
    string? ChavePix,
    string? PixNomeRecebedor,
    string? PixCidadeRecebedor,
    string? LogotipoUrl = null,
    string? LogotipoSha256 = null);

/// <summary>
/// Cliente do F5 (PDV 14.2, 14.3): do espelho <c>pessoas</c> (só os relevantes para a loja descem, D19) ou do cadastro
/// rápido deste caixa (<c>pessoas_locais</c>, F3-B38), que ainda não tem código (<paramref name="CadastroLocal"/>).
/// </summary>
public sealed record ClienteLocal(Guid Id, int Codigo, string Nome, string? Apelido, string? CpfCnpj, bool Ativa, bool CadastroLocal = false)
{
    /// <summary>O código do cadastro; o cadastrado neste caixa mostra "novo" até a pessoa definitiva chegar da nuvem.</summary>
    public string CodigoExibido => CadastroLocal ? "novo" : Codigo.ToString(CultureInfo.InvariantCulture);
}

/// <summary>O que o tempo máximo offline (30.6) lê do banco local.</summary>
/// <param name="UltimoPullSucesso">O mais antigo entre os fluxos <c>acesso</c> e <c>configuracao</c>; nulo sem pull.</param>
public sealed record SituacaoOffline(DateTimeOffset? MaiorHoraVista, DateTimeOffset? UltimoPullSucesso, long SegundosOfflineAcumulados);

/// <summary>Uma venda da lista do F12 Gestão de vendas (PDV 22.1) e da aba Vendas da Central (bloco G5).</summary>
/// <param name="Hora">Quando terminou: a finalização ou, na venda em andamento cancelada, o cancelamento.</param>
/// <param name="Formas">As formas dos pagamentos aprovados ou estornados, como o cupom as mostra.</param>
/// <param name="Finalizada">Foi paga (finalizada, mesmo que cancelada depois): só ela se reimprime ou se cancela (13.3).</param>
/// <param name="NumeroNuvem">
/// O número que a nuvem deu à venda no "Aplicar com novo número" da fila de decisão (T27; <c>resultado</c> do
/// <c>venda.finalizada</c>); nulo quando vale o do caixa.
/// </param>
/// <param name="CaixaFechadoEm">Quando o caixa (sessão) da venda fechou; nulo com o caixa aberto.</param>
/// <param name="CanceladaDepois">
/// Cancelada depois do fechamento do caixa dela (<c>cancelada_em &gt; fechada_em</c>, plano 4.3). Nenhum caminho do PDV
/// faz isso (D23 mantida); o selo só aparece se o dado chegar assim.
/// </param>
/// <param name="Nuvem">
/// O estado da venda alterado fora deste caixa (a projeção <c>vendas_status_pdv</c>, SYNC 16.3; F3-B29): cancelada no ERP
/// ou com devolução. Nulo sem linha, ou com a linha que não muda nada para o caixa (só o status fiscal, 3F).
/// </param>
public sealed record VendaDaSessao(
    Guid Id,
    long Numero,
    string NumeroExibicao,
    string Status,
    DateTimeOffset Hora,
    decimal Total,
    string Formas,
    string? CpfCnpjNota,
    Guid OperadorId,
    string? MotivoCancelamento,
    bool Finalizada,
    string? NumeroNuvem = null,
    Guid? SessaoCaixaId = null,
    DateTimeOffset? CaixaFechadoEm = null,
    bool CanceladaDepois = false,
    StatusNuvemVenda? Nuvem = null)
{
    /// <summary>
    /// Cancelada no caixa ou na nuvem (F3-B29: o que a projeção acrescenta prevalece; o cancelamento local nunca volta atrás
    /// por uma linha mais velha que ele).
    /// </summary>
    public bool CanceladaEmAlgumLugar => Status == StatusVenda.Cancelada || Nuvem is { Cancelada: true };

    /// <summary>Paga e não cancelada em lugar nenhum: só ela se reimprime ou se cancela no caixa (13.3, 22.2).</summary>
    public bool Ativa => Finalizada && !CanceladaEmAlgumLugar;

    /// <summary>A venda paga ainda não cancelada aqui que a nuvem cancelou ou devolveu: o selo da projeção (F3-B29).</summary>
    public string? SeloNuvem => Status == StatusVenda.Cancelada ? null : Nuvem?.Selo;
}

/// <summary>
/// O orçamento do espelho (<c>orcamentos</c> e os <c>itens_orcamento</c> vivos, na ordem da <c>sequencia</c>) para a
/// importação no caixa (F3-B63; PDV 24.1).
/// </summary>
public sealed record OrcamentoLocal(OrcamentoRegistro Orcamento, IReadOnlyList<ItemOrcamentoRegistro> Itens);

/// <summary>
/// O que o template de orçamento lê do espelho além do orçamento (F3-B76): a empresa e a loja já formatadas, o vendedor, o
/// documento do cliente (sem máscara) e o código de cada produto dos itens.
/// </summary>
public sealed record DadosTemplateOrcamento(
    IReadOnlyDictionary<string, string?> ValoresBase, string? VendedorNome, string? PessoaDocumento, IReadOnlyDictionary<Guid, int> CodigosProduto);

/// <summary>A venda deste caixa ainda não encerrada que já tem o orçamento (F3-B63): o número e se está suspensa.</summary>
public sealed record VendaComOrcamento(Guid VendaId, string NumeroExibicao, bool Suspensa);

/// <summary>
/// Consultas da venda real nos espelhos e no outbox (Fase 1C, C11a): cabeçalho do comprovante, cliente do F5, saldo
/// estimado (SYNC 15.2; PDV 29.1) e a situação do tempo offline (30.6). Só leitura.
/// </summary>
public sealed class ConsultasVendaLocal(IDbContextFactory<PdvDbContext> fabrica)
{
    public const int LimiteBuscaClientes = 30;

    /// <summary>Quantos orçamentos abertos a lista do F9 mostra (os mais novos primeiro).</summary>
    public const int LimiteOrcamentosAbertos = 30;

    /// <summary>
    /// O orçamento da loja pelo código (F3-B63), em qualquer status (a tela diz por que o convertido ou o cancelado não
    /// importa), sem o excluído; nulo quando o espelho não o tem.
    /// </summary>
    public async Task<OrcamentoLocal?> OrcamentoAsync(Guid lojaId, int codigo, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var orcamento = await db.Set<OrcamentoRegistro>().AsNoTracking()
            .FirstOrDefaultAsync(o => o.LojaId == lojaId && o.Codigo == codigo && o.ExcluidoEm == null, ct);
        if (orcamento is null)
        {
            return null;
        }

        var itens = await db.Set<ItemOrcamentoRegistro>().AsNoTracking()
            .Where(i => i.OrcamentoId == orcamento.Id && i.ExcluidoEm == null).OrderBy(i => i.Sequencia).ToListAsync(ct);
        return new OrcamentoLocal(orcamento, itens);
    }

    /// <summary>O orçamento pelo id (o salvo neste caixa, F3-B73, para a impressão), com os itens; nulo sem ele ou excluído.</summary>
    public async Task<OrcamentoLocal?> OrcamentoPorIdAsync(Guid id, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var orcamento = await db.Set<OrcamentoRegistro>().AsNoTracking().FirstOrDefaultAsync(o => o.Id == id && o.ExcluidoEm == null, ct);
        if (orcamento is null)
        {
            return null;
        }

        var itens = await db.Set<ItemOrcamentoRegistro>().AsNoTracking()
            .Where(i => i.OrcamentoId == id && i.ExcluidoEm == null).OrderBy(i => i.Sequencia).ToListAsync(ct);
        return new OrcamentoLocal(orcamento, itens);
    }

    /// <summary>
    /// A venda deste caixa ainda não encerrada (em andamento, em pagamento ou suspensa) que já importou o orçamento
    /// (<c>vendas_orcamento_locais</c>; F3-B63), fora a <paramref name="excetoVendaId"/>; nula sem nenhuma. A reserva da
    /// nuvem não separa as duas (o mesmo terminal renova), e o espelho só passa a Convertido na finalização.
    /// </summary>
    public async Task<VendaComOrcamento?> VendaAbertaComOrcamentoAsync(Guid orcamentoId, Guid? excetoVendaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await (
                from o in db.VendasOrcamento.AsNoTracking()
                join v in db.Vendas.AsNoTracking() on o.VendaId equals v.Id
                where o.OrcamentoId == orcamentoId && v.Id != excetoVendaId && v.ExcluidoEm == null
                      && (v.Status == StatusVenda.EmAndamento || v.Status == StatusVenda.EmPagamento || v.Status == StatusVenda.Suspensa)
                select new VendaComOrcamento(v.Id, v.NumeroExibicao, v.Status == StatusVenda.Suspensa))
            .FirstOrDefaultAsync(ct);
    }

    /// <summary>
    /// O orçamento tem um <c>orcamento.*</c> deste caixa ainda não confirmado em <c>eventos_saida</c> (a enviar, ou recusado
    /// sem o descarte; F3-B63, PDV 24.1 › canal único): a reserva online não é chamada antes de ele subir.
    /// </summary>
    public async Task<bool> OrcamentoComEventoPendenteAsync(Guid orcamentoId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var abertos = await db.EventosSaida.AsNoTracking()
            .Where(e => e.AgregadoId == orcamentoId && e.Tipo.StartsWith("orcamento.") && e.Status != StatusEventoSaida.Confirmado)
            .Select(e => new { e.Status, e.Resultado })
            .ToListAsync(ct);
        return abertos.Any(e => e.Status != StatusEventoSaida.Rejeitado || !Descartado(e.Resultado));
    }

    /// <summary>O código do orçamento ainda pendente na linha local (o <c>orcamentos.codigo</c> da nuvem é sempre ≥ 1; F3-B73).</summary>
    public const int CodigoOrcamentoPendente = 0;

    /// <summary>
    /// O número do orçamento criado neste caixa (F3-B73): o da linha local; pendente nela, o <c>codigo</c> do resultado do
    /// <c>orcamento.criado_no_caixa</c> confirmado (o push grava o resultado cru), que passa a ficar na linha local e na
    /// <c>vendas_orcamento_locais</c>. Nulo enquanto pendente (o evento não subiu, ou subiu sem o código).
    /// </summary>
    public async Task<int?> NumeroDoOrcamentoCriadoAsync(Guid orcamentoId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linha = await db.Set<OrcamentoRegistro>().FirstOrDefaultAsync(o => o.Id == orcamentoId, ct);
        if (linha is { Codigo: > CodigoOrcamentoPendente })
        {
            return linha.Codigo;
        }

        var resultado = await db.EventosSaida.AsNoTracking()
            .Where(e => e.AgregadoId == orcamentoId && e.Tipo == "orcamento.criado_no_caixa" && e.Status == StatusEventoSaida.Confirmado)
            .Select(e => e.Resultado).FirstOrDefaultAsync(ct);
        if (CodigoDoResultado(resultado) is not { } codigo)
        {
            return null;
        }

        if (linha is not null && linha.Versao == 0)
        {
            linha.Codigo = codigo;
        }

        await db.VendasOrcamento.Where(v => v.OrcamentoId == orcamentoId && v.Codigo == string.Empty)
            .ExecuteUpdateAsync(v => v.SetProperty(x => x.Codigo, "ORC" + codigo.ToString("D5", CultureInfo.InvariantCulture)), ct);
        await db.SaveChangesAsync(ct);
        return codigo;
    }

    /// <summary>
    /// Os orçamentos criados neste caixa cujo <c>orcamento.criado_no_caixa</c> a nuvem recusou (o evento <c>rejeitado</c>: o
    /// <c>erro</c> ou o <c>retido</c> da nuvem, ou o descarte na fila de decisão do ERP), com <c>true</c> no descartado (F3-B73;
    /// README › decisão 144): o recusado fica na lista do F9 como "Nº recusado", até o ERP decidir (aplicado, o número chega
    /// pelo resultado como o de qualquer outro), e o descartado sai da lista (a nuvem nunca terá o orçamento). O evento
    /// <c>erro_temporario</c> continua pendente (a fila tenta de novo).
    /// </summary>
    public async Task<IReadOnlyDictionary<Guid, bool>> OrcamentosCriadosRecusadosAsync(IReadOnlyCollection<Guid> orcamentoIds, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(orcamentoIds);
        if (orcamentoIds.Count == 0)
        {
            return new Dictionary<Guid, bool>();
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        var recusados = await db.EventosSaida.AsNoTracking()
            .Where(e => orcamentoIds.Contains(e.AgregadoId) && e.Tipo == "orcamento.criado_no_caixa" && e.Status == StatusEventoSaida.Rejeitado)
            .Select(e => new { e.AgregadoId, e.Resultado })
            .ToListAsync(ct);
        return recusados.GroupBy(e => e.AgregadoId).ToDictionary(g => g.Key, g => g.Any(e => Descartado(e.Resultado)));
    }

    /// <summary>O <c>codigo</c> do resultado do <c>orcamento.criado_no_caixa</c> (<c>{orcamento_id, codigo, ...}</c>); nulo sem ele.</summary>
    public static int? CodigoDoResultado(string? resultado)
    {
        if (string.IsNullOrWhiteSpace(resultado))
        {
            return null;
        }

        try
        {
            return JsonNode.Parse(resultado) is JsonObject o && o["codigo"] is JsonValue v && v.TryGetValue<int>(out var codigo) && codigo > 0
                ? codigo
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>
    /// Os orçamentos abertos e ativos da loja para a lista do F9 (F3-B63): os salvos neste caixa com o número pendente
    /// primeiro (F3-B73), depois os mais novos.
    /// </summary>
    public async Task<IReadOnlyList<OrcamentoRegistro>> OrcamentosAbertosAsync(Guid lojaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.Set<OrcamentoRegistro>().AsNoTracking()
            .Where(o => o.LojaId == lojaId && o.Status == "aberto" && o.Ativo && o.ExcluidoEm == null)
            .OrderBy(o => o.Codigo != CodigoOrcamentoPendente).ThenByDescending(o => o.Codigo).Take(LimiteOrcamentosAbertos).ToListAsync(ct);
    }

    /// <summary>
    /// F12 Gestão de vendas (PDV 22.1; Fase 1C, C11b): as vendas encerradas da sessão de caixa (finalizadas e canceladas),
    /// da mais nova à mais antiga, com o filtro opcional pelo número ou pelo CPF/CNPJ da nota. O número casa inteiro: o
    /// <c>numero_exibicao</c> completo ("L01-C02-000013") ou só os dígitos do número, com ou sem os zeros ("13",
    /// "000013"; nunca os da loja e do caixa do prefixo), o do caixa ou o novo que a nuvem deu (T27). Desde o bloco G5 da
    /// Central é o caso particular "uma sessão" da <see cref="ConsultasHistoricoLocal"/> (os filtros no SQL).
    /// </summary>
    public Task<IReadOnlyList<VendaDaSessao>> VendasDaSessaoAsync(Guid sessaoCaixaId, string? filtro = null, CancellationToken ct = default) =>
        new ConsultasHistoricoLocal(fabrica).VendasDaSessaoAsync(sessaoCaixaId, filtro, ct);

    /// <summary>
    /// O <c>venda.finalizada</c> da venda foi descartado na fila de decisão do ERP (<c>resultado.descartado</c>, que o
    /// heartbeat grava): a nuvem não tem a venda, e o caixa não a cancela (SYNC 9.9; PDV 13.3).
    /// </summary>
    public async Task<bool> FinalizadaDescartadaAsync(Guid vendaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await FinalizadaDescartadaAsync(db, vendaId, ct);
    }

    /// <summary>A mesma conferência num contexto já aberto (a reconferência dentro da transação do cancelamento).</summary>
    public static async Task<bool> FinalizadaDescartadaAsync(PdvDbContext db, Guid vendaId, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        var resultados = await db.EventosSaida.AsNoTracking()
            .Where(e => e.Tipo == "venda.finalizada" && e.AgregadoId == vendaId && e.Resultado != null)
            .Select(e => e.Resultado)
            .ToListAsync(ct);
        return resultados.Any(Descartado);
    }

    /// <summary>
    /// O estado da venda alterado fora deste caixa (a projeção <c>vendas_status_pdv</c>, SYNC 16.3; F3-B29), quando ele muda
    /// algo para o caixa (cancelada ou com devolução); nulo sem linha.
    /// </summary>
    public async Task<StatusNuvemVenda?> StatusNuvemAsync(Guid vendaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await StatusNuvemAsync(db, vendaId, ct);
    }

    /// <summary>A mesma leitura num contexto já aberto (a reconferência dentro da transação do cancelamento).</summary>
    public static async Task<StatusNuvemVenda?> StatusNuvemAsync(PdvDbContext db, Guid vendaId, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        return (await ConsultasHistoricoLocal.StatusNuvemAsync(db, [vendaId], ct)).GetValueOrDefault(vendaId);
    }

    /// <summary>
    /// O comprovante impresso na finalização (a primeira linha de <c>fila_impressao</c> do cupom da venda): a reimpressão
    /// (22.2) sai com o mesmo conteúdo. Nulo se o comprovante não chegou a ser gerado.
    /// </summary>
    public async Task<byte[]?> ComprovanteOriginalAsync(Guid vendaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.FilaImpressao.AsNoTracking()
            .Where(f => f.ReferenciaId == vendaId && f.TipoDocumento == "cupom")
            .OrderBy(f => f.CriadoEm)
            .Select(f => f.Conteudo)
            .FirstOrDefaultAsync(ct);
    }

    /// <summary>Dados da loja do terminal; sem a linha da loja (demonstração, carga não feita), nulo.</summary>
    public async Task<DadosLojaVenda?> DadosLojaAsync(Guid lojaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var loja = await db.Lojas.AsNoTracking().FirstOrDefaultAsync(l => l.Id == lojaId && l.ExcluidoEm == null, ct);
        if (loja is null)
        {
            return null;
        }

        var empresa = await db.Set<EmpresaRegistro>().AsNoTracking().Where(e => e.ExcluidoEm == null).FirstOrDefaultAsync(ct);
        var municipio = await db.Set<MunicipioRegistro>().AsNoTracking().Where(m => m.CodigoIbge == loja.MunicipioIbge).Select(m => m.Nome)
            .FirstOrDefaultAsync(ct);
        var partes = new List<string>();
        if (!string.IsNullOrWhiteSpace(loja.Logradouro))
        {
            partes.Add(string.IsNullOrWhiteSpace(loja.Numero) ? loja.Logradouro.Trim() : $"{loja.Logradouro.Trim()}, {loja.Numero.Trim()}");
        }

        if (!string.IsNullOrWhiteSpace(loja.Bairro))
        {
            partes.Add(loja.Bairro.Trim());
        }

        if (municipio is not null)
        {
            partes.Add(string.IsNullOrWhiteSpace(loja.Uf) ? municipio : $"{municipio}/{loja.Uf}");
        }

        return new DadosLojaVenda(
            NomeLoja: string.IsNullOrWhiteSpace(loja.NomeFantasia) ? loja.Nome : loja.NomeFantasia,
            RazaoSocial: string.IsNullOrWhiteSpace(loja.RazaoSocial) ? empresa?.RazaoSocial ?? loja.Nome : loja.RazaoSocial,
            Cnpj: Cnpj(string.IsNullOrWhiteSpace(loja.Cnpj) ? empresa?.Cnpj : loja.Cnpj),
            InscricaoEstadual: string.IsNullOrWhiteSpace(loja.Ie) ? empresa?.Ie : loja.Ie,
            Endereco: partes.Count == 0 ? null : string.Join(" - ", partes),
            Telefone: string.IsNullOrWhiteSpace(loja.Telefone) ? empresa?.Telefone : loja.Telefone,
            FraseRodape: string.IsNullOrWhiteSpace(loja.FraseRodapeCupom) ? null : loja.FraseRodapeCupom.Trim(),
            ChavePix: string.IsNullOrWhiteSpace(loja.ChavePix) ? null : loja.ChavePix.Trim(),
            PixNomeRecebedor: loja.PixNomeRecebedor ?? loja.RazaoSocial,
            PixCidadeRecebedor: loja.PixCidadeRecebedor ?? municipio,
            LogotipoUrl: loja.LogotipoUrl,
            LogotipoSha256: loja.LogotipoSha256);
    }

    /// <summary>
    /// O template de orçamento em vigor na loja (F3-B76; README › decisão 148): o <c>orcamento_logado</c> padrão e ativo da
    /// loja, senão o de todas as lojas (a mesma escolha do <c>GET /templates-documentos/padrao</c> da nuvem); nulo sem nenhum
    /// no espelho (o caixa imprime o layout simples).
    /// </summary>
    public async Task<string?> TemplateOrcamentoAsync(Guid lojaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.Set<TemplateDocumentoRegistro>().AsNoTracking()
            .Where(t => t.Tipo == "orcamento_logado" && t.Formato == "html" && t.Padrao && t.Ativo && t.ExcluidoEm == null
                        && (t.LojaId == lojaId || t.LojaId == null))
            .OrderBy(t => t.LojaId == null ? 1 : 0)
            .Select(t => t.Conteudo)
            .FirstOrDefaultAsync(ct);
    }

    /// <summary>
    /// O que o template de orçamento precisa além da linha dele (F3-B76): a empresa e a loja formatadas como o
    /// <c>valoresBase</c> da nuvem (<c>templates.controller.ts</c>: o endereço, o CNPJ com a máscara, o telefone ou o
    /// celular), o nome do vendedor, o documento do cliente (o espelho, senão o cadastro rápido deste caixa) e o código de
    /// cada produto dos itens.
    /// </summary>
    public async Task<DadosTemplateOrcamento> DadosTemplateOrcamentoAsync(Guid lojaId, OrcamentoLocal local, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(local);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var valores = new Dictionary<string, string?>(StringComparer.Ordinal);
        var empresa = await db.Set<EmpresaRegistro>().AsNoTracking().Where(e => e.ExcluidoEm == null).FirstOrDefaultAsync(ct);
        valores["empresa.razao_social"] = empresa?.RazaoSocial;
        valores["empresa.nome_fantasia"] = empresa is null ? null : empresa.NomeFantasia ?? empresa.RazaoSocial;
        valores["empresa.cnpj"] = empresa is null ? null : ValoresTemplateOrcamento.Documento(empresa.Cnpj);
        valores["empresa.telefone"] = empresa?.Telefone;
        valores["empresa.email"] = empresa?.Email;
        var loja = await db.Lojas.AsNoTracking().FirstOrDefaultAsync(l => l.Id == lojaId && l.ExcluidoEm == null, ct);
        if (loja is not null)
        {
            var municipio = await db.Set<MunicipioRegistro>().AsNoTracking().Where(m => m.CodigoIbge == loja.MunicipioIbge).Select(m => m.Nome)
                .FirstOrDefaultAsync(ct);
            valores["loja.nome"] = loja.Nome;
            valores["loja.nome_fantasia"] = loja.NomeFantasia;
            valores["loja.razao_social"] = loja.RazaoSocial;
            valores["loja.cnpj"] = ValoresTemplateOrcamento.Documento(loja.Cnpj);
            valores["loja.ie"] = loja.Ie;
            valores["loja.endereco"] = string.Join(" - ",
                $"{loja.Logradouro}, {loja.Numero}{(string.IsNullOrEmpty(loja.Complemento) ? string.Empty : " " + loja.Complemento)}",
                loja.Bairro,
                municipio is null ? loja.Uf : $"{municipio}/{loja.Uf}");
            valores["loja.telefone"] = loja.Telefone ?? loja.Celular;
            valores["loja.frase_rodape_cupom"] = loja.FraseRodapeCupom;
        }

        var o = local.Orcamento;
        var vendedor = o.VendedorId is { } v
            ? await db.Usuarios.AsNoTracking().Where(u => u.Id == v).Select(u => u.Nome).FirstOrDefaultAsync(ct)
            : null;
        string? documento = null;
        if (o.PessoaId is { } pessoa)
        {
            documento = await db.Pessoas.AsNoTracking().Where(p => p.Id == pessoa).Select(p => p.CpfCnpj).FirstOrDefaultAsync(ct)
                        ?? await db.PessoasLocais.AsNoTracking().Where(p => p.Id == pessoa).Select(p => p.CpfCnpj).FirstOrDefaultAsync(ct);
        }

        var produtos = local.Itens.Select(i => i.ProdutoId).Distinct().ToList();
        var codigos = await db.Produtos.AsNoTracking().Where(p => produtos.Contains(p.Id)).Select(p => new { p.Id, p.Codigo })
            .ToDictionaryAsync(p => p.Id, p => p.Codigo, ct);
        return new DadosTemplateOrcamento(valores, vendedor, documento, codigos);
    }

    /// <summary>
    /// O cliente com o documento (sem máscara), para vincular o CPF da nota ao cadastro (14.1) e para o documento único
    /// do cadastro rápido (14.3; F3-B38): a pessoa do espelho e, sem ela, a do cadastro rápido deste caixa que ainda não
    /// chegou ao espelho (sem o <c>no_espelho_em</c>).
    /// </summary>
    public async Task<ClienteLocal?> ClientePorDocumentoAsync(string documento, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await ClientePorDocumentoAsync(db, documento, ct);
    }

    /// <summary>O mesmo no contexto de quem chama (o cadastro rápido confere de novo dentro da transação).</summary>
    public static async Task<ClienteLocal?> ClientePorDocumentoAsync(PdvDbContext db, string documento, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        var pessoa = await db.Pessoas.AsNoTracking()
            .Where(p => p.ExcluidoEm == null && p.CpfCnpj == documento)
            .OrderByDescending(p => p.Ativa)
            .FirstOrDefaultAsync(ct);
        if (pessoa is not null)
        {
            return Cliente(pessoa);
        }

        // A linha cuja pessoa já chegou ao espelho não responde pelo documento, mesmo depois de a pessoa sair dele: o CPF
        // de um cliente excluído no ERP faz um cadastro novo (D205), e a nota não se liga ao id antigo.
        var local = await db.PessoasLocais.AsNoTracking().FirstOrDefaultAsync(l => l.NoEspelhoEm == null && l.CpfCnpj == documento, ct);
        return local is null ? null : Cliente(local);
    }

    /// <summary>
    /// O cliente da venda pelo id: a pessoa do espelho ou a do cadastro rápido deste caixa (o id local, F3-B38), esta mesmo
    /// depois de marcada no espelho (o nome das vendas antigas que citam o id local).
    /// </summary>
    public async Task<ClienteLocal?> ClienteAsync(Guid id, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var pessoa = await db.Pessoas.AsNoTracking().FirstOrDefaultAsync(p => p.Id == id && p.ExcluidoEm == null, ct);
        if (pessoa is not null)
        {
            return Cliente(pessoa);
        }

        var local = await db.PessoasLocais.AsNoTracking().FirstOrDefaultAsync(l => l.Id == id, ct);
        return local is null ? null : Cliente(local);
    }

    /// <summary>
    /// Busca local do F5 › Buscar cliente (14.2): nome ou apelido (todas as palavras, sem acento), CPF/CNPJ (com ou sem
    /// máscara) ou o código. Ativas primeiro; as inativas aparecem marcadas e não são escolhidas (a tela recusa). Sobre
    /// <c>pessoas</c> ∪ <c>pessoas_locais</c> (MD 4.4.9; F3-B38), <b>um só resultado por cliente</b>: o cadastrado neste
    /// caixa aparece pendente e também depois de incorporado, até a pessoa definitiva chegar ao espelho
    /// (<see cref="LocaisVisiveisAsync"/>).
    /// </summary>
    public async Task<IReadOnlyList<ClienteLocal>> BuscarClientesAsync(string? texto, CancellationToken ct = default)
    {
        var filtro = (texto ?? string.Empty).Trim();
        if (filtro.Length < 2)
        {
            return [];
        }

        var digitos = string.Concat(filtro.Where(char.IsAsciiLetterOrDigit)).ToUpperInvariant();
        var codigo = int.TryParse(filtro, NumberStyles.None, CultureInfo.InvariantCulture, out var n) ? n : (int?)null;
        var palavras = SemAcento(filtro).Split(' ', StringSplitOptions.RemoveEmptyEntries);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var candidatos = (await db.Pessoas.AsNoTracking().Where(p => p.ExcluidoEm == null).ToListAsync(ct)).Select(Cliente)
            .Concat((await LocaisVisiveisAsync(db, ct)).Select(Cliente));
        return candidatos
            .Where(p => (codigo is not null && !p.CadastroLocal && p.Codigo == codigo)
                        || (digitos.Length >= 3 && p.CpfCnpj is { } doc && doc.Contains(digitos, StringComparison.Ordinal))
                        || palavras.All(w => SemAcento($"{p.Nome} {p.Apelido}").Contains(w, StringComparison.Ordinal)))
            .OrderByDescending(p => p.Ativa)
            .ThenBy(p => p.Nome, StringComparer.Ordinal)
            .Take(LimiteBuscaClientes)
            .ToList();
    }

    /// <summary>
    /// Os clientes do cadastro rápido deste caixa que a busca ainda mostra (MD 4.4.9; F3-B38): os pendentes e os
    /// incorporados cuja pessoa definitiva ainda não chegou ao espelho — o intervalo entre o resultado do push e o próximo
    /// pull. A linha marcada com o <c>no_espelho_em</c> não volta mais, mesmo que a pessoa saia do espelho depois (a purga
    /// da D19 ou a exclusão no ERP, D205); a não marcada some também enquanto o espelho tem a pessoa viva pelas quatro
    /// regras de <see cref="RepositorioPessoasLocais.VistasNoEspelhoAsync"/> (a venda que escolher qualquer uma das duas
    /// chega à nuvem no mesmo cadastro).
    /// </summary>
    public static async Task<IReadOnlyList<PessoaLocalRegistro>> LocaisVisiveisAsync(PdvDbContext db, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        var locais = await db.PessoasLocais.AsNoTracking().Where(l => l.NoEspelhoEm == null).ToListAsync(ct);
        var vistas = await RepositorioPessoasLocais.VistasNoEspelhoAsync(db, locais, ct);
        return [.. locais.Where(l => !vistas.Contains(l.Id))];
    }

    /// <summary>
    /// Os vendedores do <c>F7</c> (PDV 15; F3-B28): usuários do espelho ativos, não excluídos, com "É Vendedor" e a loja
    /// do terminal nas lojas permitidas (o Master vale em todas, como no login). A busca e a ordem são do Core
    /// (<see cref="RegrasVendedor.Filtrar"/>).
    /// </summary>
    public async Task<IReadOnlyList<VendedorLocal>> VendedoresAsync(Guid lojaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var daLoja = db.UsuariosLojas.Where(l => l.LojaId == lojaId && l.ExcluidoEm == null).Select(l => l.UsuarioId);
        return await db.Usuarios.AsNoTracking()
            .Where(u => u.ExcluidoEm == null && u.Ativo && u.Vendedor && (u.Master || daLoja.Contains(u.Id)))
            .Select(u => new VendedorLocal(u.Id, u.Codigo, u.Nome))
            .ToListAsync(ct);
    }

    /// <summary>
    /// O nome do usuário do espelho (o vendedor do cupom e da tela; F3-B28), mesmo o que deixou de ser vendedor ou foi
    /// excluído depois de escolhido: a venda mostra quem atendeu. Nulo quando o espelho não o tem.
    /// </summary>
    public async Task<string?> NomeUsuarioAsync(Guid usuarioId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.Usuarios.AsNoTracking().Where(u => u.Id == usuarioId).Select(u => u.Nome).FirstOrDefaultAsync(ct);
    }

    public async Task<SituacaoOffline> SituacaoOfflineAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var conexao = await db.EstadoConexao.AsNoTracking().FirstOrDefaultAsync(ct);
        var pulls = await db.EstadoSincronizacao.AsNoTracking()
            .Where(e => e.Fluxo == "acesso" || e.Fluxo == "configuracao")
            .Select(e => e.UltimoPullSucessoEm)
            .ToListAsync(ct);
        // Fluxo sem pull ainda (terminal novo na carga) não conta: o "mais antigo" é só dos que já puxaram.
        var ultimo = pulls.Where(p => p is not null).Select(p => p!.Value).DefaultIfEmpty().Min();
        return new SituacaoOffline(conexao?.MaiorHoraVista, ultimo == default ? null : ultimo, conexao?.SegundosOfflineAcumulados ?? 0);
    }

    /// <summary>
    /// Saldo estimado (SYNC 15.2; PDV 29.1) dos produtos, sem a venda em andamento: o saldo baixado do espelho
    /// <c>saldos_estoque</c> (estoque da loja, tipos vendáveis, também no espelho <c>tipos_estoque</c>) menos o que as vendas finalizadas deste caixa ainda não
    /// refletidas baixam. Refletido = evento confirmado e (cursor do fluxo <c>estoque</c> ≥ <c>versao_nuvem_fim</c>, ou a
    /// linha do saldo com versão acima da <c>versao_nuvem</c>). O rejeitado continua contando (a venda aconteceu); o
    /// descartado no ERP (<c>resultado.descartado</c>) deixa de contar. A baixa vem do payload: o item ou, no produzido,
    /// os insumos de <c>componentes_estoque</c>; os componentes do combo já são itens. Desde o F3-B15, na v2, também os
    /// complementos do item não cancelado: os insumos da <c>componentes_estoque</c> da linha ou o vinculado com saldo
    /// próprio (o mesmo <c>Venda.BaixasEstimadas</c> da venda em andamento). A venda finalizada cancelada no caixa
    /// (<c>venda.cancelada</c> forma A, C11b) devolve a baixa até o estorno se refletir. Desde o F3-B47, o item do
    /// <c>troca.registrada</c> com destino "estoque" (só o produto com saldo próprio) soma até a entrada se refletir, e a
    /// venda trocada e depois cancelada devolve só o vendido − o devolvido nas trocas deste caixa.
    /// </summary>
    public async Task<IReadOnlyDictionary<Guid, decimal>> SaldosEstimadosAsync(IReadOnlyCollection<Guid> produtos, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(produtos);
        var resultado = produtos.Distinct().ToDictionary(p => p, _ => 0m);
        if (resultado.Count == 0)
        {
            return resultado;
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        var lojaId = await db.IdentidadeTerminal.AsNoTracking().Select(i => (Guid?)i.LojaId).FirstOrDefaultAsync(ct);
        var estoqueId = await db.Lojas.AsNoTracking().Where(l => l.Id == lojaId && l.ExcluidoEm == null).Select(l => (Guid?)l.EstoqueId)
            .FirstOrDefaultAsync(ct);
        var ids = resultado.Keys.ToList();
        // A linha de um tipo que deixou de ser vendável sai do filtro do pull mas fica no espelho (até a ressincronização
        // em sombra da SYNC 6.11, F3-B68, que a tira na troca) com a última quantidade baixada: o tipo não vendável no
        // espelho `tipos_estoque` não conta. O tipo que ainda não desceu conta (a linha só desce se o tipo era vendável na nuvem).
        var naoVendaveis = db.Set<TipoEstoqueRegistro>().Where(t => !t.Vendavel && t.ExcluidoEm == null).Select(t => t.Id);
        var linhas = await db.Set<SaldoEstoqueRegistro>().AsNoTracking()
            .Where(s => s.EstoqueId == estoqueId && ids.Contains(s.ProdutoId) && s.VariacaoId == null && s.ExcluidoEm == null
                        && !naoVendaveis.Contains(s.TipoEstoqueId))
            .ToListAsync(ct);
        var versaoLinha = new Dictionary<Guid, long>();
        foreach (var l in linhas)
        {
            resultado[l.ProdutoId] += l.Quantidade;
            // A maior entre as linhas do produto; negativa só se todas ficaram com a marca da ressincronização.
            versaoLinha[l.ProdutoId] = versaoLinha.TryGetValue(l.ProdutoId, out var v) ? Math.Max(v, l.Versao) : l.Versao;
        }

        var cursor = await db.EstadoSincronizacao.AsNoTracking().Where(e => e.Fluxo == "estoque").Select(e => (long?)e.Cursor).FirstOrDefaultAsync(ct) ?? 0;
        var eventos = await db.EventosSaida.AsNoTracking()
            .Where(e => e.Tipo == "venda.finalizada"
                        && (e.Status != StatusEventoSaida.Confirmado || e.VersaoNuvemFim == null || e.VersaoNuvemFim > cursor))
            .Select(e => new { e.Status, e.VersaoNuvem, e.VersaoNuvemFim, e.VersaoSchema, e.Payload, e.Resultado })
            .ToListAsync(ct);

        // C11b: a venda finalizada cancelada no caixa (forma A) devolve o estoque na nuvem; até o estorno se refletir, o
        // que ela baixou volta ao estimado. O payload da forma A não traz os itens: vêm do `venda.finalizada` dela.
        var cancelamentos = await db.EventosSaida.AsNoTracking()
            .Where(e => e.Tipo == "venda.cancelada"
                        && (e.Status != StatusEventoSaida.Confirmado || e.VersaoNuvemFim == null || e.VersaoNuvemFim > cursor))
            .Select(e => new { e.AgregadoId, e.Status, e.VersaoNuvem, e.VersaoNuvemFim, e.Resultado })
            .ToListAsync(ct);
        var vendasCanceladas = cancelamentos.Where(c => !Descartado(c.Resultado)).Select(c => c.AgregadoId).Distinct().ToList();
        var finalizadas = await db.EventosSaida.AsNoTracking()
            .Where(e => e.Tipo == "venda.finalizada" && vendasCanceladas.Contains(e.AgregadoId))
            .Select(e => new { e.AgregadoId, e.VersaoSchema, e.Payload, e.Resultado })
            .ToListAsync(ct);

        var lidos = eventos.Where(e => !Descartado(e.Resultado)).Select(e => (Evento: e, Baixas: Ler(e.Payload, e.VersaoSchema))).ToList();
        var lidasCanceladas = finalizadas.GroupBy(f => f.AgregadoId).Select(g => g.First())
            .Where(f => !Descartado(f.Resultado))
            .ToDictionary(f => f.AgregadoId, f => Ler(f.Payload, f.VersaoSchema));
        var vinculados = await VinculadosComSaldoAsync(
            db, lidos.SelectMany(l => l.Baixas.Vinculados).Concat(lidasCanceladas.Values.SelectMany(l => l.Vinculados)).Select(v => v.Complemento), ct);

        foreach (var (e, lido) in lidos)
        {
            foreach (var (produtoId, quantidade) in Baixas(lido, vinculados))
            {
                if (!resultado.ContainsKey(produtoId))
                {
                    continue;
                }

                if (!RefletidoNaLinha(e.Status, e.VersaoNuvem, e.VersaoNuvemFim, versaoLinha.GetValueOrDefault(produtoId)))
                {
                    resultado[produtoId] -= quantidade;
                }
            }
        }

        // F3-B47 (F3-B44): a venda trocada aqui e cancelada depois devolve só o vendido − o devolvido (a troca já
        // devolveu o resto, ao estoque ou à avaria). As trocas vêm das tabelas locais, refletidas ou não.
        var devolvidoNaVenda = await DevolvidoPorVendaAsync(db, vendasCanceladas, ct);
        foreach (var c in cancelamentos.Where(c => !Descartado(c.Resultado)))
        {
            // Forma B (venda em andamento) não tem `venda.finalizada`: não baixou nada.
            if (!lidasCanceladas.TryGetValue(c.AgregadoId, out var lido))
            {
                continue;
            }

            var devolvido = devolvidoNaVenda.GetValueOrDefault(c.AgregadoId) ?? [];
            foreach (var (produtoId, baixa) in Baixas(lido, vinculados))
            {
                var jaVoltou = Math.Min(baixa, devolvido.GetValueOrDefault(produtoId));
                devolvido[produtoId] = devolvido.GetValueOrDefault(produtoId) - jaVoltou;
                var quantidade = baixa - jaVoltou;
                var refletido = RefletidoNaLinha(c.Status, c.VersaoNuvem, c.VersaoNuvemFim, versaoLinha.GetValueOrDefault(produtoId));
                if (resultado.ContainsKey(produtoId) && !refletido && quantidade > 0m)
                {
                    resultado[produtoId] += quantidade;
                }
            }
        }

        // F3-B47 (PDV 29.1; MD 4.5): o item da troca que volta ao estoque entra no estimado até a nuvem refletir a
        // entrada; a avaria, o produzido, o kit, o serviço e o produto sem controle de estoque nunca (D93, D218).
        foreach (var (status, versaoNuvem, versaoNuvemFim, produtoId, quantidade) in await EntradasDeTrocaAsync(db, resultado.Keys, cursor, ct))
        {
            if (!RefletidoNaLinha(status, versaoNuvem, versaoNuvemFim, versaoLinha.GetValueOrDefault(produtoId)))
            {
                resultado[produtoId] += quantidade;
            }
        }

        return resultado;
    }

    /// <summary>
    /// Os itens dos <c>troca.registrada</c> ainda não refletidos (o mesmo filtro dos eventos de venda) com destino
    /// "estoque" e produto com saldo próprio no espelho, só dos <paramref name="produtos"/> pedidos.
    /// </summary>
    private static async Task<List<(string Status, long? VersaoNuvem, long? VersaoNuvemFim, Guid Produto, decimal Quantidade)>> EntradasDeTrocaAsync(
        PdvDbContext db, IEnumerable<Guid> produtos, long cursor, CancellationToken ct)
    {
        var eventos = await db.EventosSaida.AsNoTracking()
            .Where(e => e.Tipo == "troca.registrada"
                        && (e.Status != StatusEventoSaida.Confirmado || e.VersaoNuvemFim == null || e.VersaoNuvemFim > cursor))
            .Select(e => new { e.Status, e.VersaoNuvem, e.VersaoNuvemFim, e.Payload, e.Resultado })
            .ToListAsync(ct);
        var pedidos = produtos.ToHashSet();
        var linhas = new List<(string, long?, long?, Guid, decimal)>();
        foreach (var e in eventos.Where(e => !Descartado(e.Resultado)))
        {
            using var doc = JsonDocument.Parse(e.Payload);
            if (!doc.RootElement.TryGetProperty("itens_troca", out var itens) || itens.ValueKind != JsonValueKind.Array)
            {
                continue;
            }

            foreach (var i in itens.EnumerateArray())
            {
                var produto = Guid.Parse(i.GetProperty("produto_id").GetString()!);
                if (i.GetProperty("destino").GetString() == "estoque" && pedidos.Contains(produto))
                {
                    linhas.Add((e.Status, e.VersaoNuvem, e.VersaoNuvemFim, produto, Decimal(i.GetProperty("quantidade"))));
                }
            }
        }

        if (linhas.Count == 0)
        {
            return [];
        }

        var ids = linhas.Select(l => l.Item4).Distinct().ToList();
        var semBaixaPropria = new[] { TipoProduto.Kit, TipoProduto.Produzido, TipoProduto.Servico };
        var comSaldo = await db.Produtos.AsNoTracking()
            .Where(p => ids.Contains(p.Id) && p.ControlaEstoque && !semBaixaPropria.Contains(p.Tipo))
            .Select(p => p.Id)
            .ToListAsync(ct);
        return linhas.Where(l => comSaldo.Contains(l.Item4)).ToList();
    }

    /// <summary>O devolvido por produto em cada venda, pelas trocas registradas neste caixa (o cancelamento da venda trocada).</summary>
    private static async Task<Dictionary<Guid, Dictionary<Guid, decimal>>> DevolvidoPorVendaAsync(
        PdvDbContext db, IReadOnlyCollection<Guid> vendas, CancellationToken ct)
    {
        if (vendas.Count == 0)
        {
            return [];
        }

        var linhas = await (
                from i in db.ItensTroca.AsNoTracking()
                join t in db.Trocas.AsNoTracking() on i.TrocaId equals t.Id
                where t.VendaOrigemId != null && vendas.Contains(t.VendaOrigemId.Value) && t.Status == "registrada"
                select new { Venda = t.VendaOrigemId!.Value, i.ProdutoId, i.Quantidade })
            .ToListAsync(ct);
        return linhas.GroupBy(l => l.Venda)
            .ToDictionary(g => g.Key, g => g.GroupBy(l => l.ProdutoId).ToDictionary(p => p.Key, p => p.Sum(l => l.Quantidade)));
    }

    /// <summary>
    /// O que um <c>venda.finalizada</c> baixa, lido do payload: <see cref="Fixas"/> são o item não cancelado ou os insumos
    /// da ficha dele (unidade base) e, na v2, os insumos da <c>componentes_estoque</c> da linha do complemento;
    /// <see cref="Vinculados"/> são as linhas de complemento da v2 sem a lista, cujo vinculado a nuvem baixa pelo cadastro
    /// (<see cref="VinculadosComSaldoAsync"/>), com as vezes = quantidade do item × a do complemento.
    /// </summary>
    private sealed record BaixasDoPayload(List<(Guid Produto, decimal Quantidade)> Fixas, List<(Guid Complemento, decimal Vezes)> Vinculados);

    /// <summary>
    /// Lê as baixas do payload. Os complementos (F3-B15) contam só na v2 e só os do item não cancelado, a mesma regra do
    /// <c>baixaDoComplemento</c> da nuvem: na v1 ela grava os complementos sem baixa nenhuma.
    /// </summary>
    private static BaixasDoPayload Ler(string payload, int versaoSchema)
    {
        var fixas = new List<(Guid, decimal)>();
        var vinculados = new List<(Guid, decimal)>();
        using var doc = JsonDocument.Parse(payload);
        if (!doc.RootElement.TryGetProperty("itens_venda", out var itens) || itens.ValueKind != JsonValueKind.Array)
        {
            return new BaixasDoPayload(fixas, vinculados);
        }

        var ativos = new Dictionary<Guid, decimal>();
        foreach (var i in itens.EnumerateArray())
        {
            if (i.TryGetProperty("cancelado", out var c) && c.ValueKind == JsonValueKind.True)
            {
                continue;
            }

            if (i.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String)
            {
                ativos[Guid.Parse(id.GetString()!)] = Decimal(i.GetProperty("quantidade"));
            }

            if (Componentes(i) is { } comps)
            {
                fixas.AddRange(comps);
                continue;
            }

            fixas.Add((Guid.Parse(i.GetProperty("produto_id").GetString()!), Decimal(i.GetProperty("quantidade"))));
        }

        if (versaoSchema < 2
            || !doc.RootElement.TryGetProperty("itens_venda_complementos", out var linhas) || linhas.ValueKind != JsonValueKind.Array)
        {
            return new BaixasDoPayload(fixas, vinculados);
        }

        foreach (var l in linhas.EnumerateArray())
        {
            if (!l.TryGetProperty("item_venda_id", out var item) || item.ValueKind != JsonValueKind.String
                || !ativos.TryGetValue(Guid.Parse(item.GetString()!), out var quantidadeItem))
            {
                continue;
            }

            if (Componentes(l) is { } comps)
            {
                fixas.AddRange(comps);
                continue;
            }

            if (l.TryGetProperty("complemento_id", out var opcao) && opcao.ValueKind == JsonValueKind.String)
            {
                var quantidade = l.TryGetProperty("quantidade", out var q) && q.ValueKind != JsonValueKind.Null ? Decimal(q) : 1m;
                vinculados.Add((Guid.Parse(opcao.GetString()!), quantidadeItem * quantidade));
            }
        }

        return new BaixasDoPayload(fixas, vinculados);
    }

    /// <summary>A <c>componentes_estoque</c> não vazia da linha (item ou complemento); nula sem ela.</summary>
    private static List<(Guid, decimal)>? Componentes(JsonElement linha) =>
        linha.TryGetProperty("componentes_estoque", out var comps) && comps.ValueKind == JsonValueKind.Array && comps.GetArrayLength() > 0
            ? comps.EnumerateArray().Select(x => (Guid.Parse(x.GetProperty("produto_id").GetString()!), Decimal(x.GetProperty("quantidade")))).ToList()
            : null;

    /// <summary>As baixas do payload, com o vinculado de cada complemento resolvido pelo espelho (3 casas, a conta da nuvem).</summary>
    private static IEnumerable<(Guid Produto, decimal Quantidade)> Baixas(BaixasDoPayload lido, IReadOnlyDictionary<Guid, (Guid Produto, decimal QuantidadeBaixa)> vinculados)
    {
        foreach (var x in lido.Fixas)
        {
            yield return x;
        }

        foreach (var (complemento, vezes) in lido.Vinculados)
        {
            if (vinculados.TryGetValue(complemento, out var v) && Arredondamento.Arred3(vezes * v.QuantidadeBaixa) is > 0m and var quantidade)
            {
                yield return (v.Produto, quantidade);
            }
        }
    }

    /// <summary>
    /// As opções (espelho <c>produtos_complementos</c>, pelo id, como a nuvem lê o cadastro dela) com <c>baixa_estoque</c>
    /// cujo vinculado tem saldo próprio: <c>controla_estoque</c> e não é kit, produzido nem serviço (o produzido baixa
    /// pela <c>componentes_estoque</c> da linha; os outros a nuvem só custeia).
    /// </summary>
    private static async Task<Dictionary<Guid, (Guid Produto, decimal QuantidadeBaixa)>> VinculadosComSaldoAsync(
        PdvDbContext db, IEnumerable<Guid> complementos, CancellationToken ct)
    {
        var ids = complementos.Distinct().ToList();
        if (ids.Count == 0)
        {
            return [];
        }

        var semBaixaPropria = new[] { TipoProduto.Kit, TipoProduto.Produzido, TipoProduto.Servico };
        var linhas = await db.Set<ProdutoComplementoRegistro>().AsNoTracking()
            .Where(o => ids.Contains(o.Id) && o.BaixaEstoque && o.ProdutoId != null)
            .Join(db.Produtos.AsNoTracking().Where(p => p.ControlaEstoque && !semBaixaPropria.Contains(p.Tipo)),
                o => o.ProdutoId, p => (Guid?)p.Id, (o, p) => new { o.Id, Produto = p.Id, o.QuantidadeBaixa })
            .ToListAsync(ct);
        return linhas.ToDictionary(l => l.Id, l => (l.Produto, l.QuantidadeBaixa));
    }

    /// <summary>
    /// Comodato estimado do cliente por casco (MD 4.5; PDV 10.12 [PDV-2]; F3-B40), sem a venda em andamento:
    /// <c>max(0, saldos_vasilhame_pessoas.quantidade + Σ emprestados de vendas finalizadas e não canceladas, não refletidos −
    /// Σ baixas de comodato não refletidas − Σ emprestados já na nuvem, de vendas canceladas com o cancelamento não
    /// refletido)</c>. Agrupa pelo id definitivo do cliente (<c>pessoas_locais.pessoa_id_final</c>, senão
    /// <c>pessoas_aliases</c>, senão o próprio id): o cliente criado neste caixa, já incorporado, soma o que emprestou com o
    /// id local e o saldo da definitiva. Refletido = evento confirmado e (a linha do saldo com versão acima da
    /// <c>versao_nuvem</c>, ou o cursor do fluxo <c>pessoas</c> ≥ <c>versao_nuvem_fim</c>); o rejeitado continua contando
    /// (a venda aconteceu), o descartado não. As vendas suspensas não contam (o empréstimo só acontece na conclusão).
    /// </summary>
    public async Task<IReadOnlyDictionary<Guid, int>> ComodatoEstimadoAsync(Guid pessoaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var definitivo = await IdDefinitivoAsync(db, pessoaId, ct);
        var grupo = new HashSet<Guid> { pessoaId, definitivo };
        grupo.UnionWith(await db.PessoasLocais.AsNoTracking().Where(l => l.PessoaIdFinal == definitivo).Select(l => l.Id).ToListAsync(ct));
        grupo.UnionWith(await db.Set<PessoaAliasRegistro>().AsNoTracking()
            .Where(a => a.PessoaId == definitivo && a.ExcluidoEm == null).Select(a => a.AliasId).ToListAsync(ct));

        var resultado = new Dictionary<Guid, decimal>();
        var versaoLinha = new Dictionary<Guid, long>();
        foreach (var l in await db.Set<SaldoVasilhamePessoaRegistro>().AsNoTracking()
                     .Where(s => s.PessoaId == definitivo && s.ExcluidoEm == null).ToListAsync(ct))
        {
            resultado[l.ProdutoVasilhameId] = resultado.GetValueOrDefault(l.ProdutoVasilhameId) + l.Quantidade;
            versaoLinha[l.ProdutoVasilhameId] = versaoLinha.TryGetValue(l.ProdutoVasilhameId, out var v) ? Math.Max(v, l.Versao) : l.Versao;
        }

        var cursor = await db.EstadoSincronizacao.AsNoTracking().Where(e => e.Fluxo == "pessoas").Select(e => (long?)e.Cursor).FirstOrDefaultAsync(ct) ?? 0;
        bool Refletido(string status, long? versaoNuvem, long? versaoNuvemFim, Guid casco) =>
            RefletidoNaLinha(status, versaoNuvem, versaoNuvemFim, versaoLinha.GetValueOrDefault(casco))
            || (status == StatusEventoSaida.Confirmado && versaoNuvemFim is { } fim && cursor >= fim);

        // Pré-filtro de custo no SQL (como o saldo estimado do estoque; a eventos_saida não é purgada e, com a v3 anunciada,
        // toda venda é v3): o evento confirmado com versao_nuvem_fim até o cursor do fluxo pessoas já está refletido (o
        // Refletido abaixo dá true para ele), então não precisa ser lido. Ficam os não refletidos, e as finalizadas (mesmo
        // refletidas) das vendas com o cancelamento ainda não refletido, que tiram do saldo o empréstimo já na nuvem. Só os
        // payloads com algum emprestado (o JCS grava "emprestados":N sem espaço; o texto decimal "N.000"
        // também passa) e só as baixas de comodato são lidos.
        var cancelamentosPendentes = (await db.EventosSaida.AsNoTracking()
                .Where(e => e.Tipo == "venda.cancelada"
                            && (e.Status != StatusEventoSaida.Confirmado || e.VersaoNuvemFim == null || e.VersaoNuvemFim > cursor))
                .Select(e => new { e.AgregadoId, e.Resultado })
                .ToListAsync(ct))
            .Where(c => !Descartado(c.Resultado))
            .Select(c => c.AgregadoId)
            .Distinct()
            .ToList();

        var finalizadas = await db.EventosSaida.AsNoTracking()
            .Where(e => e.Tipo == "venda.finalizada" && e.VersaoSchema >= 3
                        && (e.Status != StatusEventoSaida.Confirmado || e.VersaoNuvemFim == null || e.VersaoNuvemFim > cursor
                            || cancelamentosPendentes.Contains(e.AgregadoId))
                        && (EF.Functions.Glob(e.Payload, "*\"emprestados\":[1-9]*")
                            || EF.Functions.Glob(e.Payload, "*\"emprestados\":\"[1-9]*")))
            .Select(e => new { e.AgregadoId, e.Status, e.VersaoNuvem, e.VersaoNuvemFim, e.Payload, e.Resultado })
            .ToListAsync(ct);

        // Os cancelamentos não descartados dessas vendas: a venda cancelada não empresta; o empréstimo dela que já estava
        // na nuvem sai do saldo até o cancelamento se refletir.
        var agregados = finalizadas.Select(f => f.AgregadoId).Distinct().ToList();
        var cancelamentos = agregados.Count == 0
            ? []
            : (await db.EventosSaida.AsNoTracking()
                    .Where(e => e.Tipo == "venda.cancelada" && agregados.Contains(e.AgregadoId))
                    .Select(e => new { e.AgregadoId, e.Status, e.VersaoNuvem, e.VersaoNuvemFim, e.Resultado })
                    .ToListAsync(ct))
                .Where(c => !Descartado(c.Resultado))
                .GroupBy(c => c.AgregadoId)
                .ToDictionary(g => g.Key, g => g.First());

        foreach (var f in finalizadas.Where(f => !Descartado(f.Resultado)))
        {
            foreach (var (casco, quantidade) in EmprestadosDoPayload(f.Payload, grupo))
            {
                var refletida = Refletido(f.Status, f.VersaoNuvem, f.VersaoNuvemFim, casco);
                if (!cancelamentos.TryGetValue(f.AgregadoId, out var c))
                {
                    if (!refletida)
                    {
                        resultado[casco] = resultado.GetValueOrDefault(casco) + quantidade;
                    }
                }
                else if (refletida && !Refletido(c.Status, c.VersaoNuvem, c.VersaoNuvemFim, casco))
                {
                    resultado[casco] = resultado.GetValueOrDefault(casco) - quantidade;
                }
            }
        }

        var baixas = await db.EventosSaida.AsNoTracking()
            .Where(e => e.Tipo == "vasilhame.movimentado" && e.VersaoSchema >= 2
                        && (e.Status != StatusEventoSaida.Confirmado || e.VersaoNuvemFim == null || e.VersaoNuvemFim > cursor)
                        && e.Payload.Contains("\"baixa_comodato\""))
            .Select(e => new { e.Status, e.VersaoNuvem, e.VersaoNuvemFim, e.Payload, e.Resultado })
            .ToListAsync(ct);
        foreach (var b in baixas.Where(b => !Descartado(b.Resultado)))
        {
            using var doc = JsonDocument.Parse(b.Payload);
            if (!doc.RootElement.TryGetProperty("movimentos_vasilhame", out var m) || m.ValueKind != JsonValueKind.Object
                || !m.TryGetProperty("destino", out var destino) || destino.GetString() != "baixa_comodato"
                || !m.TryGetProperty("pessoa_id", out var pessoa) || pessoa.ValueKind != JsonValueKind.String
                || !grupo.Contains(Guid.Parse(pessoa.GetString()!)))
            {
                continue;
            }

            var casco = Guid.Parse(m.GetProperty("produto_vasilhame_id").GetString()!);
            if (!Refletido(b.Status, b.VersaoNuvem, b.VersaoNuvemFim, casco))
            {
                resultado[casco] = resultado.GetValueOrDefault(casco) - Decimal(m.GetProperty("quantidade"));
            }
        }

        return resultado
            .Select(r => (Casco: r.Key, Saldo: (int)Math.Max(0m, Math.Floor(r.Value))))
            .Where(r => r.Saldo > 0)
            .ToDictionary(r => r.Casco, r => r.Saldo);
    }

    /// <summary>
    /// O id definitivo da pessoa (MD 4.5): a <c>pessoa_id_final</c> do cadastro rápido deste caixa já incorporado, senão o
    /// destino do alias (a pessoa fundida na nuvem), senão o próprio id.
    /// </summary>
    internal static async Task<Guid> IdDefinitivoAsync(PdvDbContext db, Guid pessoaId, CancellationToken ct)
    {
        var final = await db.PessoasLocais.AsNoTracking().Where(l => l.Id == pessoaId).Select(l => l.PessoaIdFinal).FirstOrDefaultAsync(ct);
        var id = final ?? pessoaId;
        var alias = await db.Set<PessoaAliasRegistro>().AsNoTracking()
            .Where(a => a.AliasId == id && a.ExcluidoEm == null).Select(a => (Guid?)a.PessoaId).FirstOrDefaultAsync(ct);
        return alias ?? id;
    }

    /// <summary>Os <c>emprestados</c> do bloco <c>vasilhames</c> de um <c>venda.finalizada</c> v3 para as pessoas do grupo.</summary>
    private static IEnumerable<(Guid Casco, decimal Quantidade)> EmprestadosDoPayload(string payload, HashSet<Guid> grupo)
    {
        using var doc = JsonDocument.Parse(payload);
        if (!doc.RootElement.TryGetProperty("vasilhames", out var lista) || lista.ValueKind != JsonValueKind.Array)
        {
            return [];
        }

        var linhas = new List<(Guid, decimal)>();
        foreach (var x in lista.EnumerateArray())
        {
            if (x.TryGetProperty("emprestados", out var e) && Decimal(e) > 0m
                && x.TryGetProperty("pessoa_id", out var p) && p.ValueKind == JsonValueKind.String && grupo.Contains(Guid.Parse(p.GetString()!)))
            {
                linhas.Add((Guid.Parse(x.GetProperty("produto_vasilhame_id").GetString()!), Decimal(e)));
            }
        }

        return linhas;
    }

    private static decimal Decimal(JsonElement e) =>
        e.ValueKind == JsonValueKind.String ? decimal.Parse(e.GetString()!, CultureInfo.InvariantCulture) : e.GetDecimal();

    /// <summary>
    /// O evento confirmado já está na linha do espelho (MD 4.5): a linha tem versão acima da <c>versao_nuvem</c> dele ou,
    /// com a marca da ressincronização (F3-B71; README › decisão 143: a <c>versao</c> negativa, <c>-cursor</c> da hora em
    /// que a nuvem restaurada foi percebida, que a linha guarda até a nuvem mandar a dela), o fim dele até aquele cursor:
    /// a linha que a nuvem restaurada não mandou de novo continua com tudo o que o caixa tinha puxado. Sem a regra, a
    /// emissão e o uso já confirmados de um vale que a nuvem perdeu voltariam a contar (o estimado subiria), e a venda
    /// confirmada baixaria de novo o saldo do produto.
    /// </summary>
    public static bool RefletidoNaLinha(string status, long? versaoNuvem, long? versaoNuvemFim, long versaoLinha) =>
        status == StatusEventoSaida.Confirmado
        && ((versaoNuvem is { } v && versaoLinha > v) || (versaoLinha < 0 && versaoNuvemFim is { } fim && fim <= -versaoLinha));

    /// <summary>
    /// <c>resultado.descartado = true</c>: o evento foi descartado na fila de decisão do ERP (decisão final na nuvem). Também
    /// tira o evento da consulta horária do <c>GET /sync/eventos-status</c> (nada mais muda para ele).
    /// </summary>
    public static bool Descartado(string? resultado)
    {
        if (string.IsNullOrWhiteSpace(resultado))
        {
            return false;
        }

        try
        {
            using var doc = JsonDocument.Parse(resultado);
            return doc.RootElement.ValueKind == JsonValueKind.Object
                   && doc.RootElement.TryGetProperty("descartado", out var d) && d.ValueKind == JsonValueKind.True;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static ClienteLocal Cliente(PessoaRegistro p) => new(p.Id, p.Codigo, p.Nome, p.Apelido, p.CpfCnpj, p.Ativa);

    private static ClienteLocal Cliente(PessoaLocalRegistro l) => new(l.Id, 0, l.Nome, null, l.CpfCnpj, Ativa: true, CadastroLocal: true);

    /// <summary>CNPJ com a máscara do cupom (14 posições); outro formato sai como veio.</summary>
    private static string? Cnpj(string? cnpj) =>
        cnpj is { Length: 14 } c ? $"{c[..2]}.{c[2..5]}.{c[5..8]}/{c[8..12]}-{c[12..]}" : cnpj;

    private static string SemAcento(string texto)
    {
        var normalizado = texto.ToUpperInvariant().Normalize(NormalizationForm.FormD);
        var sb = new StringBuilder(normalizado.Length);
        foreach (var c in normalizado)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark)
            {
                sb.Append(c);
            }
        }

        return sb.ToString();
    }
}
