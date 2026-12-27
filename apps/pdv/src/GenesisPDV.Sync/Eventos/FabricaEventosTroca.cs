using System.Text.Json.Nodes;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Protocolo;
using F = GenesisPDV.Sync.Protocolo.FormatoProtocolo;

namespace GenesisPDV.Sync.Eventos;

/// <summary>
/// <c>troca.registrada</c> v1 (SYNC 9.16; PDV 23; F3-B47), agregado <c>troca</c>, montado das linhas locais com as regras da
/// <see cref="FabricaEventosCaixa"/>: chaves = tabelas, campos = colunas, sem as padrão nem as que só a nuvem preenche
/// (<c>trocas.codigo</c>, <c>origem</c>, o cancelamento). O vale da troca imediata e do vale-troca sobe <b>dentro</b> do
/// evento (nunca um <c>vale.emitido</c> à parte), com o <c>conferencia_hash</c> e nunca os 4 dígitos; a devolução em
/// dinheiro leva a saída <c>devolucao_troca</c> da gaveta. Anunciado em <c>versoes_schema</c> desde o F3-B53 (release R4,
/// PDV 0.15.0; <c>RecursoNuvem.TrocaR4</c>): o caixa só o gera com o recurso anunciado. O <c>ContratosEventosTests</c> confere o
/// payload contra as fixtures <c>troca.registrada*.payload.json</c>.
/// </summary>
public static class FabricaEventosTroca
{
    public const string Tipo = "troca.registrada";
    public const string AgregadoTipo = "troca";
    public const int VersaoSchema = 1;

    /// <summary>
    /// O evento da troca. <paramref name="vale"/> e <paramref name="emissao"/> vão juntos (troca imediata e vale-troca);
    /// <paramref name="movimento"/> só na devolução em dinheiro. Depende da sessão e, com o cliente cadastrado neste caixa
    /// ainda não confirmado, da pessoa (SYNC 8.5); a troca não depende da venda de origem (a nuvem aceita a troca que chega
    /// antes da venda de outro caixa, D217).
    /// </summary>
    /// <param name="clienteLocal">O cliente é do cadastro rápido deste caixa (<c>pessoa.criada_no_caixa</c>).</param>
    public static EventoParaOutbox TrocaRegistrada(
        TrocaRegistro troca,
        IReadOnlyList<ItemTrocaRegistro> itens,
        ValeRegistro? vale,
        MovimentoValeRegistro? emissao,
        MovimentoCaixaRegistro? movimento,
        Guid eventoId,
        bool clienteLocal = false)
    {
        ArgumentNullException.ThrowIfNull(troca);
        ArgumentNullException.ThrowIfNull(itens);
        if (troca.SessaoCaixaId is not { } sessao || troca.TerminalId is null)
        {
            throw new InvalidOperationException("troca.registrada exige a sessão de caixa e o terminal da troca.");
        }

        var comVale = ResolucaoTroca.EmiteVale(troca.Resolucao);
        if (comVale != (vale is not null && emissao is not null) || (movimento is not null) != (troca.Resolucao == ResolucaoTroca.Dinheiro))
        {
            throw new InvalidOperationException("troca.registrada: o vale e a emissão só no vale (troca imediata e vale-troca); a saída da gaveta só no dinheiro.");
        }

        var payload = new JsonObject
        {
            ["trocas"] = new JsonObject
            {
                ["id"] = F.Uuid(troca.Id),
                ["loja_id"] = F.Uuid(troca.LojaId),
                ["caixa_id"] = F.Uuid(troca.CaixaId),
                ["terminal_id"] = F.Uuid(troca.TerminalId),
                ["sessao_caixa_id"] = F.Uuid(sessao),
                ["numero_caixa"] = troca.NumeroCaixa,
                ["venda_origem_id"] = F.Uuid(troca.VendaOrigemId),
                ["sem_venda_origem"] = troca.SemVendaOrigem,
                ["cliente_id"] = F.Uuid(troca.ClienteId),
                ["operador_id"] = F.Uuid(troca.OperadorId),
                ["autorizado_por_id"] = F.Uuid(troca.AutorizadoPorId),
                ["motivo"] = troca.Motivo,
                ["resolucao"] = troca.Resolucao,
                ["valor_total"] = F.Dinheiro(troca.ValorTotal),
                ["vale_id"] = F.Uuid(troca.ValeId),
                ["venda_nova_id"] = null,
                ["movimento_caixa_id"] = F.Uuid(troca.MovimentoCaixaId),
                ["documento_fiscal_id"] = null,
                ["ocorrida_em"] = F.DataHora(troca.OcorridaEm),
                ["status"] = "registrada",
            },
            ["itens_troca"] = new JsonArray([.. itens.OrderBy(i => i.Sequencia).Select(Item)]),
            ["vales"] = vale is null ? new JsonArray() : new JsonArray(Vale(vale)),
            ["movimentos_vale"] = emissao is null ? new JsonArray() : new JsonArray(MovimentoVale(emissao)),
            ["movimentos_caixa"] = movimento is null ? new JsonArray() : new JsonArray(FabricaEventosCaixa.Movimento(movimento)),
        };
        List<DependenciaOutbox> dependencias = [DependenciaOutbox.Sessao(sessao)];
        if (clienteLocal && troca.ClienteId is { } cliente)
        {
            dependencias.Add(DependenciaOutbox.Pessoa(cliente));
        }

        var jcs = Jcs.Serializar(payload);
        return new EventoParaOutbox(eventoId, Tipo, VersaoSchema, AgregadoTipo, troca.Id, troca.OcorridaEm, jcs, Jcs.Sha256Hex(jcs))
        {
            UsuarioId = troca.OperadorId,
            SessaoCaixaId = sessao,
            Dependencias = dependencias,
        };
    }

    /// <summary>A dependência da venda nova da troca imediata (SYNC 8.5): ela paga com o vale que a troca emite.</summary>
    public static DependenciaOutbox Dependencia(Guid trocaId) => new(AgregadoTipo, trocaId);

    private static JsonObject Item(ItemTrocaRegistro i) => new()
    {
        ["id"] = F.Uuid(i.Id),
        ["troca_id"] = F.Uuid(i.TrocaId),
        ["sequencia"] = i.Sequencia,
        ["item_venda_origem_id"] = F.Uuid(i.ItemVendaOrigemId),
        ["produto_id"] = F.Uuid(i.ProdutoId),
        ["variacao_id"] = F.Uuid(i.VariacaoId),
        ["lote_id"] = F.Uuid(i.LoteId),
        ["quantidade"] = F.Quantidade(i.Quantidade),
        ["valor_unitario"] = F.Preco(i.ValorUnitario),
        ["valor_total"] = F.Dinheiro(i.ValorTotal),
        ["destino"] = i.Destino,
        ["motivo"] = i.Motivo,
    };

    /// <summary>
    /// A linha do vale como a nuvem a cria: o saldo é o valor original (a linha local fica com saldo 0 e versão 0 até o pull,
    /// e o saldo estimado conta a emissão pelo <c>movimentos_vale</c>, MD 4.5).
    /// </summary>
    internal static JsonObject Vale(ValeRegistro v) => new()
    {
        ["id"] = F.Uuid(v.Id),
        ["codigo"] = v.Codigo,
        ["tipo"] = v.Tipo,
        ["pessoa_id"] = F.Uuid(v.PessoaId),
        ["loja_emissao_id"] = F.Uuid(v.LojaEmissaoId),
        ["terminal_emissao_id"] = F.Uuid(v.TerminalEmissaoId),
        ["valor_original"] = F.Dinheiro(v.ValorOriginal),
        ["saldo"] = F.Dinheiro(v.ValorOriginal),
        ["validade"] = F.Data(v.Validade),
        ["status"] = v.Status,
        ["origem_tipo"] = v.OrigemTipo,
        ["origem_id"] = F.Uuid(v.OrigemId),
        ["conferencia_hash"] = v.ConferenciaHash,
        ["emitido_em"] = F.DataHora(v.EmitidoEm),
        ["emitido_por_id"] = F.Uuid(v.EmitidoPorId),
    };

    /// <summary>A linha de <c>movimentos_vale</c> (MD 3.13.2): a emissão aqui; no <see cref="FabricaEventosVale"/>, também a utilização e o cancelamento.</summary>
    internal static JsonObject MovimentoVale(MovimentoValeRegistro m) => new()
    {
        ["id"] = F.Uuid(m.Id),
        ["vale_id"] = F.Uuid(m.ValeId),
        ["tipo"] = m.Tipo,
        ["valor"] = F.Dinheiro(m.Valor),
        ["venda_id"] = F.Uuid(m.VendaId),
        ["pagamento_venda_id"] = F.Uuid(m.PagamentoVendaId),
        ["troca_id"] = F.Uuid(m.TrocaId),
        ["terminal_id"] = F.Uuid(m.TerminalId),
        ["usuario_id"] = F.Uuid(m.UsuarioId),
        ["ocorrido_em"] = F.DataHora(m.OcorridoEm),
    };
}
