using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Vendas;

namespace GenesisPDV.Fiscal;

/// <summary>Dados de cabeçalho/rodapé do comprovante (vêm de <c>empresa</c>, <c>lojas</c> e da sessão).</summary>
/// <param name="LogotipoSha256">
/// O logotipo da loja no topo do cupom (F3-B25; SYNC 6.12): o sha256 da <c>cupom_mono</c> que já está no cache local. O
/// cupom leva só a referência (<see cref="Hardware.Impressora.LogotipoEscPos"/>), e a imagem entra na hora de imprimir;
/// nulo = o cupom sai sem ele, igual ao de antes.
/// </param>
/// <param name="NomeVendedor">O vendedor da venda (PDV 15; F3-B28), na linha "Vendedor: X"; nulo = sem a linha.</param>
/// <param name="RotuloVendedor">"Vendedor" ou "Atendente" (<c>pdv.atendente_ao_inves_vendedor</c>).</param>
/// <param name="Promocoes">Os nomes das promoções dos itens (PDV 19.2; F3-B36); a que falta sai como "PROMOÇÃO".</param>
/// <param name="Vales">
/// O saldo que fica e a validade de cada vale que pagou a venda, pelo id do vale (PDV 16.11; F3-B46): a linha "Saldo restante
/// do vale" embaixo do pagamento; o vale fora dele sai sem a linha.
/// </param>
/// <param name="LiberouBaixaInterna">
/// Quem liberou a baixa interna (PDV 16.14; F3-B52): o supervisor da liberação <c>consumo_interno</c>, ou o operador com a
/// permissão; vai no comprovante da baixa ("Liberado por"). Nulo fora da baixa.
/// </param>
public sealed record CabecalhoDocumento(
    string NomeLoja,
    string RazaoSocial,
    string? Cnpj,
    string? InscricaoEstadual,
    string? Endereco,
    string? Telefone,
    string NomeOperador,
    string? FraseRodape = null,
    string TituloRecibo = "COMPROVANTE DE VENDA",
    string VersaoApp = "0.1.0",
    string FusoHorario = Core.Comum.DiaOperacional.FusoPadrao,
    string? LogotipoSha256 = null,
    string? NomeVendedor = null,
    string RotuloVendedor = "Vendedor",
    IReadOnlyDictionary<Guid, NomePromocao>? Promocoes = null,
    IReadOnlyDictionary<Guid, ValeNoCupom>? Vales = null,
    string? LiberouBaixaInterna = null);

/// <summary>O vale no cupom (PDV 16.11; F3-B46): o saldo depois deste pagamento e a validade.</summary>
public sealed record ValeNoCupom(decimal SaldoRestante, DateOnly Validade);

/// <param name="StatusFiscal">Valor para <c>vendas.status_fiscal</c>.</param>
/// <param name="Impressao">Documento pronto para a impressora (ESC/POS), que vai para a <c>fila_impressao</c>.</param>
/// <param name="TipoDocumentoImpressao">Valor de <c>fila_impressao.tipo_documento</c>.</param>
public sealed record DocumentoEmitido(string StatusFiscal, byte[] Impressao, string TipoDocumentoImpressao, string? ChaveAcesso = null);

/// <summary>
/// Emissão do documento de saída da venda finalizada (PDV 18). A venda já está gravada quando o emissor é chamado
/// (PDV 17.1): falha aqui nunca desfaz a venda.
/// </summary>
public interface IEmissorDocumento
{
    /// <summary>Valor de <c>lojas.tipo_emissao</c> atendido: <c>nao_fiscal</c>, <c>nfce</c>, <c>sat</c>, <c>mfe</c>.</summary>
    string TipoEmissao { get; }

    Task<DocumentoEmitido> EmitirAsync(Venda venda, CabecalhoDocumento cabecalho, CancellationToken ct = default);
}

/// <summary>
/// Emissor de documento fiscal (NFC-e na Fase 3F; SAT/MFE sob demanda), pela mesma interface do não fiscal
/// (ADR-11). Acrescenta o cancelamento, que só existe para documento fiscal.
/// </summary>
public interface IEmissorFiscal : IEmissorDocumento
{
    Task CancelarAsync(Venda venda, string justificativa, CancellationToken ct = default);
}
