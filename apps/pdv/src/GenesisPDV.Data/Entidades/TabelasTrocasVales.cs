using GenesisPDV.Data.Convencoes;

namespace GenesisPDV.Data.Entidades;

// Tabelas de movimento da troca e do vale (MD 3.13.1, 3.13.2 e 4.3; Fase 3, F3-B46, migração EF `TrocasVales`): mesmas
// colunas e CHECKs da nuvem (migração 0029 da API; o EsquemaNuvemTests confere contra o Esquema.g.cs). As colunas que só a
// nuvem preenche (`trocas.codigo`, o documento fiscal) existem e ficam nulas. A troca nasce no caixa no F3-B47; os
// movimentos do vale já no F3-B46, para o saldo estimado (MD 4.5): a utilização da venda paga em vale e o estorno dela no
// cancelamento. Nenhuma delas sobe sozinha: o evento que leva o movimento (o `venda.finalizada` v3, o `venda.cancelada`,
// o `troca.registrada`, os `vale.*`) é o que vai à nuvem, e o `movimentos_vale.evento_id` aponta para ele.

/// <summary><c>trocas</c> (MD 3.13.1): a troca ou devolução registrada no caixa (F3-B47).</summary>
public class TrocaRegistro : LinhaMovimento
{
    /// <summary>Só a nuvem numera (<c>seq_codigo_trocas</c>); aqui fica nulo.</summary>
    public int? Codigo { get; set; }

    public string Origem { get; set; } = "pdv";
    public Guid LojaId { get; set; }
    public Guid CaixaId { get; set; }
    public Guid? TerminalId { get; set; }
    public Guid? SessaoCaixaId { get; set; }
    public short NumeroCaixa { get; set; }
    public Guid? VendaOrigemId { get; set; }
    public bool SemVendaOrigem { get; set; }
    public Guid? ClienteId { get; set; }
    public Guid OperadorId { get; set; }
    public Guid? AutorizadoPorId { get; set; }
    public string Motivo { get; set; } = string.Empty;

    /// <summary><c>troca_imediata</c>, <c>vale_troca</c> ou <c>dinheiro</c>.</summary>
    public string Resolucao { get; set; } = string.Empty;

    [Escala(Escalas.Dinheiro)] public decimal ValorTotal { get; set; }
    public Guid? ValeId { get; set; }
    public Guid? VendaNovaId { get; set; }
    public Guid? MovimentoCaixaId { get; set; }

    /// <summary>A NF-e de entrada da devolução é da fase fiscal: nula.</summary>
    public Guid? DocumentoFiscalId { get; set; }

    public DateTimeOffset OcorridaEm { get; set; }
    public string Status { get; set; } = "registrada";
    public DateTimeOffset? CanceladaEm { get; set; }
    public string? MotivoCancelamento { get; set; }
}

/// <summary><c>itens_troca</c> (MD 3.13.1): o que voltou na troca, com o destino (estoque ou avaria).</summary>
public class ItemTrocaRegistro : LinhaMovimento
{
    public Guid TrocaId { get; set; }
    public int Sequencia { get; set; }
    public Guid? ItemVendaOrigemId { get; set; }
    public Guid ProdutoId { get; set; }
    public Guid? VariacaoId { get; set; }
    public Guid? LoteId { get; set; }
    [Escala(Escalas.Quantidade)] public decimal Quantidade { get; set; }
    [Escala(Escalas.Preco)] public decimal ValorUnitario { get; set; }
    [Escala(Escalas.Dinheiro)] public decimal ValorTotal { get; set; }

    /// <summary><c>estoque</c> ou <c>avaria</c>.</summary>
    public string Destino { get; set; } = "estoque";

    public string? Motivo { get; set; }
}

/// <summary>
/// <c>movimentos_vale</c> (MD 3.13.2, 4.3, 4.5): cada fato do vale feito neste caixa, para o saldo estimado
/// (<c>vales.saldo + Σ movimentos não refletidos</c>). O <see cref="EventoId"/> é o id do evento do outbox que leva o
/// movimento (fora do payload): liga o movimento ao "refletido" da MD 4.5, à purga da janela e à linha adiada (4.4.12),
/// seja o agregado a venda, a troca, o vale ou a devolução de cascos. Imutável, como na nuvem: a correção é outro movimento.
/// </summary>
public class MovimentoValeRegistro : LinhaMovimento
{
    public Guid ValeId { get; set; }

    /// <summary><c>emissao</c>, <c>utilizacao</c>, <c>estorno_utilizacao</c>, <c>cancelamento</c>, <c>expiracao</c> ou <c>ajuste</c>.</summary>
    public string Tipo { get; set; } = string.Empty;

    /// <summary>Emissão e estorno positivos, utilização negativa (<c>ck_movimentos_vale_sinal</c>).</summary>
    [Escala(Escalas.Dinheiro)] public decimal Valor { get; set; }

    public Guid? VendaId { get; set; }
    public Guid? PagamentoVendaId { get; set; }
    public Guid? TrocaId { get; set; }
    public Guid? TerminalId { get; set; }
    public Guid? UsuarioId { get; set; }
    public DateTimeOffset OcorridoEm { get; set; }
    public Guid? EventoId { get; set; }
}

/// <summary>Valores de <c>movimentos_vale.tipo</c> que o caixa grava.</summary>
public static class TipoMovimentoVale
{
    public const string Emissao = "emissao";
    public const string Utilizacao = "utilizacao";
    public const string EstornoUtilizacao = "estorno_utilizacao";
    public const string Cancelamento = "cancelamento";
}

/// <summary>
/// <c>alteracoes_adiadas</c> (MD 4.4.12; SYNC 6.10; só local): a linha do pull que não foi aplicada porque o agregado tem
/// evento local pendente (hoje só a de <c>vales</c>, F3-B46; os orçamentos no F3-B63). Guarda só a alteração mais nova;
/// é aplicada pelo mesmo upsert do pull quando o evento pendente é confirmado ou descartado, e nunca é apagada sem isso.
/// </summary>
public class AlteracaoAdiada
{
    public string Tabela { get; set; } = string.Empty;
    public Guid RegistroId { get; set; }
    public long Versao { get; set; }

    /// <summary>A linha completa recebida, em JSON (as colunas como o pull as mandou).</summary>
    public string Linha { get; set; } = "{}";

    public DateTimeOffset CriadoEm { get; set; }
}

/// <summary>
/// <c>vales_tentativas</c> (MD 4.4.16; D96, D227; só local): os erros seguidos dos 4 dígitos de conferência de um vale neste
/// caixa. Cinco bloqueiam o vale por 15 minutos (<see cref="BloqueadoAte"/>) ou até a liberação de quem tem
/// <c>pdv.troca.realizar</c>; o acerto zera. Resiste à reabertura do app (é uma tabela, não memória).
/// </summary>
public class ValeTentativa
{
    public Guid ValeId { get; set; }
    public int Erros { get; set; }
    public DateTimeOffset? BloqueadoAte { get; set; }
    public DateTimeOffset AtualizadoEm { get; set; }
}
