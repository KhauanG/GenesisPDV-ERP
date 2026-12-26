using System.Globalization;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Hardware.Impressora;

/// <summary>
/// O que o vale impresso leva (PDV 16.11, 23.2; F3-B47; D96, D226). Os 4 dígitos (<see cref="Conferencia"/>) só existem
/// aqui e no trabalho <c>vale</c> da <c>fila_impressao</c> (apagado no fechamento do caixa, ou em até 7 dias se não saiu):
/// nunca em log, auditoria, evento nem pacote de suporte.
/// </summary>
/// <param name="Titulo">"VALE-TROCA" (a troca) ou "VALE-COMPRA" (o avulso, F3-B48).</param>
/// <param name="Saldo">O saldo impresso: o valor emitido, ou o restante depois da venda nova na troca imediata.</param>
/// <param name="Conferencia">Os 4 dígitos (D96); nulo com <c>pdv.vale_exige_conferencia</c> desligada.</param>
/// <param name="FraseBloqueio">A frase de bloqueio do vale compra (<c>vendas.vale_frase_bloqueio</c>); nula = nenhuma.</param>
/// <param name="Rodape">O rodapé do vale compra (<c>vendas.vale_rodape</c>); nulo = nenhum.</param>
public sealed record DadosVale(
    string NomeLoja,
    string Titulo,
    string Codigo,
    decimal ValorOriginal,
    decimal Saldo,
    DateOnly Validade,
    DateTimeOffset EmitidoEm,
    string? Conferencia,
    string? Cliente,
    string Operador,
    string? FraseBloqueio,
    string? Rodape);

/// <summary>
/// O vale na térmica (PDV 16.11, 23.2; F3-B47), ao lado do <see cref="LayoutCracha"/>: a loja, o título, o Code128 do código
/// <c>VC…</c>, o valor, o saldo, a validade, os 4 dígitos de conferência e as frases da loja. Vai pela fila (trabalho
/// <c>vale</c>): a reimpressão da falha sai do mesmo conteúdo, com os mesmos dígitos e a marca <see cref="MarcaSegundaVia"/>.
/// </summary>
public static class LayoutVale
{
    public const string TipoDocumento = "vale";
    public const string TituloTroca = "VALE-TROCA";

    /// <summary>O vale avulso do F11 › C (F3-B48): o mesmo layout, com este título.</summary>
    public const string TituloCompra = "VALE-COMPRA";
    public const string MarcaSegundaVia = "*** 2ª VIA ***";
    public const string RotuloConferencia = "Código de conferência:";
    public const string AvisoConferencia = "Guarde: os 4 dígitos são pedidos no uso do vale.";

    public static byte[] Gerar(DadosVale v, TimeZoneInfo fuso, int colunas = 48)
    {
        ArgumentNullException.ThrowIfNull(v);
        ArgumentNullException.ThrowIfNull(fuso);
        var p = new ConstrutorEscPos(colunas);
        p.Centro(v.NomeLoja.ToUpperInvariant(), negrito: true);
        p.Centro(v.Titulo, negrito: true);
        p.Separador();
        p.Code128(v.Codigo);
        p.Avancar(1);
        p.Colunado("Valor:", $"R$ {NumeroBr.Dinheiro(v.ValorOriginal)}");
        p.Colunado("Saldo:", $"R$ {NumeroBr.Dinheiro(v.Saldo)}");
        p.Colunado("Válido até:", v.Validade.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture));
        p.Colunado("Emitido em:", TimeZoneInfo.ConvertTime(v.EmitidoEm, fuso).ToString("dd/MM/yyyy HH:mm", CultureInfo.InvariantCulture));
        if (!string.IsNullOrWhiteSpace(v.Cliente))
        {
            p.Linha($"Cliente: {v.Cliente.Trim()}");
        }

        p.Linha($"Operador: {v.Operador}");
        if (!string.IsNullOrWhiteSpace(v.Conferencia))
        {
            p.Separador();
            p.Colunado(RotuloConferencia, v.Conferencia);
            p.Centro(AvisoConferencia);
        }

        if (!string.IsNullOrWhiteSpace(v.FraseBloqueio))
        {
            p.Separador();
            p.Centro(v.FraseBloqueio.Trim());
        }

        if (!string.IsNullOrWhiteSpace(v.Rodape))
        {
            p.Avancar(1);
            p.Centro(v.Rodape.Trim());
        }

        p.Cortar();
        return p.ParaBytes();
    }

    /// <summary>
    /// A 2ª via (D226): a marca na frente do conteúdo original da fila, sem montar de novo (os mesmos dígitos, que o caixa não
    /// guarda em outro lugar).
    /// </summary>
    public static byte[] SegundaVia(byte[] original, int colunas = 48)
    {
        ArgumentNullException.ThrowIfNull(original);
        var marca = new ConstrutorEscPos(colunas).Centro(MarcaSegundaVia, negrito: true).ParaBytes();
        return [.. marca, .. original];
    }
}
