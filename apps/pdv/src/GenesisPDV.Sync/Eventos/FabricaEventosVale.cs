using System.Text.Json.Nodes;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Protocolo;
using F = GenesisPDV.Sync.Protocolo.FormatoProtocolo;

namespace GenesisPDV.Sync.Eventos;

/// <summary>
/// Os eventos das operações de vale avulsas no caixa (F11 › C; SYNC 9.17; PDV 23; F3-B48), agregado <c>vale</c>, montados
/// das linhas locais com as regras da <see cref="FabricaEventosCaixa"/> (chaves = tabelas, campos = colunas):
/// <list type="bullet">
/// <item><c>vale.emitido</c> v1: o vale avulso (<c>origem_tipo = 'manual'</c>, sem origem) com o <c>conferencia_hash</c> e
/// nunca os 4 dígitos, e a emissão do valor original; sem <c>saldo_local_antes</c>.</item>
/// <item><c>vale.utilizado</c> v1: o resgate do saldo em dinheiro, a utilização (negativa) e a saída
/// <c>devolucao_troca</c> da gaveta (sem <c>troca_id</c>), com o <c>saldo_local_antes</c> que o caixa enxergava (MD 4.5).</item>
/// <item><c>vale.cancelado</c> v1: as colunas de cancelamento do vale e o movimento <c>cancelamento</c> de −saldo (nenhum
/// com o saldo zerado, e feito pelo operador), com o <c>saldo_local_antes</c>; o <c>usuario_id</c> é o operador, e quem
/// liberou fica no <c>cancelado_por_id</c>.</item>
/// </list>
/// Anunciados em <c>versoes_schema</c> desde o F3-B53 (release R4, PDV 0.15.0; <see cref="Push.RecursoNuvem.ValesR4"/>,
/// <see cref="Push.RecursoNuvem.ValeUtilizadoR4"/>, <see cref="Push.RecursoNuvem.ValeCanceladoR4"/>): o caixa só gera cada
/// um com o próprio tipo anunciado. O
/// <c>ContratoValeTests</c> confere os payloads contra as fixtures <c>vale.*.payload.json</c>.
/// </summary>
public static class FabricaEventosVale
{
    public const string TipoEmitido = "vale.emitido";
    public const string TipoUtilizado = "vale.utilizado";
    public const string TipoCancelado = "vale.cancelado";
    public const string AgregadoTipo = "vale";
    public const int VersaoSchema = 1;

    /// <summary>Os três tipos do F11 › C (a reidratação recria as linhas deles).</summary>
    public static readonly IReadOnlySet<string> Tipos = new HashSet<string>(StringComparer.Ordinal) { TipoEmitido, TipoUtilizado, TipoCancelado };

    /// <summary>
    /// O <c>vale.emitido</c> da emissão avulsa. Depende da sessão (o caixa aberto) e, com o cliente cadastrado neste caixa
    /// ainda não confirmado, da pessoa (SYNC 8.5).
    /// </summary>
    /// <param name="clienteLocal">O cliente é do cadastro rápido deste caixa (<c>pessoa.criada_no_caixa</c>).</param>
    public static EventoParaOutbox ValeEmitido(ValeRegistro vale, MovimentoValeRegistro emissao, Guid sessaoCaixaId, Guid eventoId, bool clienteLocal = false)
    {
        ArgumentNullException.ThrowIfNull(vale);
        ArgumentNullException.ThrowIfNull(emissao);
        if (vale.OrigemTipo != RepositorioCaixa.OrigemValeAvulso || vale.OrigemId is not null || emissao.Tipo != TipoMovimentoVale.Emissao
            || emissao.ValeId != vale.Id || emissao.Valor != vale.ValorOriginal || emissao.VendaId is not null || emissao.TrocaId is not null)
        {
            throw new InvalidOperationException("vale.emitido: só o vale avulso (manual, sem origem) com a emissão do valor original.");
        }

        var payload = new JsonObject
        {
            ["vales"] = new JsonArray(FabricaEventosTroca.Vale(vale)),
            ["movimentos_vale"] = new JsonArray(FabricaEventosTroca.MovimentoVale(emissao)),
        };
        List<DependenciaOutbox> dependencias = [DependenciaOutbox.Sessao(sessaoCaixaId)];
        if (clienteLocal && vale.PessoaId is { } pessoa)
        {
            dependencias.Add(DependenciaOutbox.Pessoa(pessoa));
        }

        return Montar(TipoEmitido, vale.Id, vale.EmitidoEm, payload, vale.EmitidoPorId, sessaoCaixaId, dependencias, eventoId);
    }

    /// <summary>
    /// O <c>vale.utilizado</c> do resgate em dinheiro. Depende da sessão (a saída da gaveta) e do vale (SYNC 8.5: o vale
    /// emitido aqui e ainda não aplicado na nuvem; a <paramref name="trocaDoVale"/>, quando o vale nasceu numa troca deste
    /// caixa que a nuvem ainda não tem).
    /// </summary>
    public static EventoParaOutbox ValeUtilizado(
        MovimentoValeRegistro utilizacao, MovimentoCaixaRegistro movimento, decimal saldoLocalAntes, Guid eventoId, Guid? trocaDoVale = null)
    {
        ArgumentNullException.ThrowIfNull(utilizacao);
        ArgumentNullException.ThrowIfNull(movimento);
        if (utilizacao.Tipo != TipoMovimentoVale.Utilizacao || utilizacao.Valor >= 0m || movimento.Tipo != TipoMovimentoCaixa.DevolucaoTroca
            || movimento.Valor != -utilizacao.Valor || movimento.TrocaId is not null || utilizacao.VendaId is not null
            || utilizacao.PagamentoVendaId is not null || utilizacao.TrocaId is not null)
        {
            throw new InvalidOperationException("vale.utilizado: só o resgate em dinheiro, a utilização e a saída da gaveta do mesmo valor, sem troca.");
        }

        var payload = new JsonObject
        {
            ["movimentos_vale"] = new JsonArray(FabricaEventosTroca.MovimentoVale(utilizacao)),
            ["movimentos_caixa"] = new JsonArray(FabricaEventosCaixa.Movimento(movimento)),
            ["saldo_local_antes"] = F.Dinheiro(saldoLocalAntes),
        };
        List<DependenciaOutbox> dependencias = [DependenciaOutbox.Sessao(movimento.SessaoCaixaId), Dependencia(utilizacao.ValeId)];
        if (trocaDoVale is { } troca)
        {
            dependencias.Add(FabricaEventosTroca.Dependencia(troca));
        }

        return Montar(TipoUtilizado, utilizacao.ValeId, utilizacao.OcorridoEm, payload, movimento.OperadorId, movimento.SessaoCaixaId, dependencias, eventoId);
    }

    /// <summary>
    /// O <c>vale.cancelado</c> do vale deste terminal. Depende do vale (e da troca dele, se a nuvem ainda não a tem); a
    /// sessão vai no envelope (o cancelamento é feito com o caixa aberto), mas não é dependência: nada da gaveta muda.
    /// </summary>
    /// <param name="operadorId">
    /// O <c>usuario_id</c> do envelope: o operador que executou (SYNC 7.3). O <c>cancelado_por_id</c> é quem liberou, ou ele
    /// mesmo (README do PDV › decisão 134): com a liberação, os dois aparecem na nuvem.
    /// </param>
    public static EventoParaOutbox ValeCancelado(
        ValeRegistro vale, MovimentoValeRegistro? cancelamento, decimal saldoLocalAntes, Guid sessaoCaixaId, Guid operadorId, Guid eventoId,
        Guid? trocaDoVale = null)
    {
        ArgumentNullException.ThrowIfNull(vale);
        if (vale.Status != StatusVale.Cancelado || vale.CanceladoEm is not { } canceladoEm || vale.CanceladoPorId is not { } canceladoPor
            || string.IsNullOrWhiteSpace(vale.MotivoCancelamento) || (cancelamento?.Valor ?? 0m) != -saldoLocalAntes
            || (cancelamento is not null && (cancelamento.Tipo != TipoMovimentoVale.Cancelamento || cancelamento.ValeId != vale.Id)))
        {
            throw new InvalidOperationException("vale.cancelado: as colunas de cancelamento e o movimento que zera o saldo local.");
        }

        var payload = new JsonObject
        {
            ["vales"] = new JsonObject
            {
                ["id"] = F.Uuid(vale.Id),
                ["status"] = StatusVale.Cancelado,
                ["cancelado_em"] = F.DataHora(canceladoEm),
                ["cancelado_por_id"] = F.Uuid(canceladoPor),
                ["motivo_cancelamento"] = vale.MotivoCancelamento,
            },
            ["movimentos_vale"] = cancelamento is null ? new JsonArray() : new JsonArray(FabricaEventosTroca.MovimentoVale(cancelamento)),
            ["saldo_local_antes"] = F.Dinheiro(saldoLocalAntes),
        };
        List<DependenciaOutbox> dependencias = [Dependencia(vale.Id)];
        if (trocaDoVale is { } troca)
        {
            dependencias.Add(FabricaEventosTroca.Dependencia(troca));
        }

        return Montar(TipoCancelado, vale.Id, canceladoEm, payload, operadorId, sessaoCaixaId, dependencias, eventoId);
    }

    /// <summary>A dependência do vale (SYNC 8.5): o <c>vale.emitido</c> deste caixa que a nuvem ainda não aplicou.</summary>
    public static DependenciaOutbox Dependencia(Guid valeId) => new(AgregadoTipo, valeId);

    private static EventoParaOutbox Montar(
        string tipo, Guid valeId, DateTimeOffset ocorridoEm, JsonObject payload, Guid usuarioId, Guid sessaoCaixaId,
        IReadOnlyList<DependenciaOutbox> dependencias, Guid eventoId)
    {
        var jcs = Jcs.Serializar(payload);
        return new EventoParaOutbox(eventoId, tipo, VersaoSchema, AgregadoTipo, valeId, ocorridoEm, jcs, Jcs.Sha256Hex(jcs))
        {
            UsuarioId = usuarioId,
            SessaoCaixaId = sessaoCaixaId,
            Dependencias = dependencias,
        };
    }
}
