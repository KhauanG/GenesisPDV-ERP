using GenesisPDV.Core.Caixa;

namespace GenesisPDV.Hardware.Impressora;

/// <summary>
/// O crachá do supervisor na térmica (PDV 31.3; F3-B27), pela Central › Impressora e gaveta (F10): a loja, o nome e o
/// código de quem está na Central, o Code128 <c>U</c> + código (<see cref="Cracha"/>, o mesmo do crachá A4 do ERP) e o
/// lembrete de que o PIN continua obrigatório. Impresso direto, como o teste (não entra na fila nem na reimpressão).
/// </summary>
public static class LayoutCracha
{
    public const string Titulo = "CRACHÁ DO CAIXA";
    public const string Instrucao = "Passe no campo Usuário do login ou da liberação do supervisor e digite o PIN.";
    public const string Aviso = "O PIN continua obrigatório: perder o crachá não libera nada.";

    public static byte[] Gerar(ConfiguracaoImpressora c, string nomeLoja, string nomeUsuario, int codigoUsuario)
    {
        ArgumentNullException.ThrowIfNull(c);
        var p = new ConstrutorEscPos(c.Colunas);
        p.Centro(nomeLoja.ToUpperInvariant(), negrito: true);
        p.Centro(Titulo, negrito: true);
        p.Separador();
        p.Centro(nomeUsuario.ToUpperInvariant(), negrito: true);
        p.Centro($"Código {codigoUsuario}");
        p.Avancar(1);
        p.Code128(Cracha.Conteudo(codigoUsuario));
        p.Avancar(1);
        p.Centro(Instrucao);
        p.Centro(Aviso);
        p.Cortar();
        return p.ParaBytes();
    }
}
