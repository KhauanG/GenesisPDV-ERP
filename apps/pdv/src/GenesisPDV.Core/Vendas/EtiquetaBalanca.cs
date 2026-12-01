namespace GenesisPDV.Core.Vendas;

/// <summary>
/// O layout da etiqueta de balança em vigor na loja (PDV 10.6; <c>geral.tipo_balanca</c>, <c>geral.balanca_prefixo</c>,
/// <c>geral.balanca_tamanho_codigo</c> e <c>geral.balanca_tamanho_valor</c>, da empresa ou do "Personalizar" da loja).
/// </summary>
/// <param name="PorValor"><c>geral.tipo_balanca = 'valor'</c> (R$ com 2 casas); falso = <c>peso</c> (kg com 3 casas).</param>
/// <param name="Prefixo">Um dígito (padrão <c>2</c>).</param>
/// <param name="TamanhoCodigo">Dígitos do PLU (4 a 6).</param>
/// <param name="TamanhoValor">Dígitos do valor ou do peso (5 ou 6).</param>
public sealed record ConfiguracaoBalanca(bool PorValor, string Prefixo, int TamanhoCodigo, int TamanhoValor)
{
    public const string TipoPeso = "peso";
    public const string TipoValor = "valor";

    /// <summary>Os padrões do catálogo (shared <c>configuracoes.ts</c>): Valor, prefixo 2, código 5, valor 6.</summary>
    public static ConfiguracaoBalanca Padrao { get; } = new(true, "2", 5, 6);

    /// <summary>
    /// O layout cabe em 13 dígitos: prefixo (1) + código + valor + DV (1). Código 6 + valor 6 dá 14 e não cabe: com ela
    /// em vigor o caixa não interpreta etiqueta (10.10, regra 4; o ERP e a API recusam gravar a combinação). Fora das
    /// faixas do catálogo (prefixo não numérico, código fora de 4–6, valor fora de 5–6), também não.
    /// </summary>
    public bool Valida =>
        Prefixo is [var p] && char.IsAsciiDigit(p)
        && TamanhoCodigo is >= 4 and <= 6
        && TamanhoValor is >= 5 and <= 6
        && 1 + TamanhoCodigo + TamanhoValor + 1 <= LeitorEtiqueta.Tamanho;
}

/// <summary>A etiqueta lida: o PLU e o valor (R$ no tipo Valor, kg no tipo Peso), já com as casas.</summary>
/// <param name="Codigo">Os 13 dígitos lidos (o <c>codigo_lido</c> do item).</param>
public sealed record EtiquetaLida(string Codigo, int Plu, decimal Valor, bool PorValor)
{
    /// <summary>"R$ 15,90" ou "1,590 kg": o que a etiqueta diz, para as mensagens.</summary>
    public string Texto => PorValor ? $"R$ {Numeros.NumeroBr.Dinheiro(Valor)}" : $"{Numeros.NumeroBr.Quantidade(Valor)} kg";
}

public enum SituacaoLeitura
{
    /// <summary>Não é etiqueta neste layout (outro prefixo, outro tamanho, layout inválido): segue o "não encontrado".</summary>
    NaoEtiqueta,

    /// <summary>Prefixo e tamanho de etiqueta, mas o DV não confere: "Etiqueta de balança ilegível, bipe de novo".</summary>
    Ilegivel,

    Lida,
}

public sealed record LeituraEtiqueta(SituacaoLeitura Situacao, EtiquetaLida? Etiqueta = null);

/// <summary>
/// O leitor puro da etiqueta EAN-13 de prefixo 2 (PDV 10.6; 10.10; Fase 3, F3-B21): <c>prefixo</c> + <c>código</c> +
/// (enchimento, ignorado) + <c>valor</c> + <c>DV</c>. Só é chamado depois de o código exato não achar produto (10.2,
/// passo 3): o código exato tem prioridade. <c>2 0123 99 01590 7</c> com código 4 e valor 5 lê o PLU 123, ignora o
/// <c>99</c> e lê <c>01590</c>.
/// </summary>
public static class LeitorEtiqueta
{
    public const int Tamanho = 13;

    public const string MensagemIlegivel = "Etiqueta de balança ilegível, bipe de novo";

    public const string MensagemComMultiplicador = "Etiqueta de balança: a etiqueta já contém a quantidade.";

    public static LeituraEtiqueta Ler(string? codigo, ConfiguracaoBalanca configuracao)
    {
        ArgumentNullException.ThrowIfNull(configuracao);
        if (!configuracao.Valida || codigo is not { Length: Tamanho } || !codigo.All(char.IsAsciiDigit)
            || codigo[0] != configuracao.Prefixo[0])
        {
            return new LeituraEtiqueta(SituacaoLeitura.NaoEtiqueta);
        }

        if (DigitoVerificador(codigo.AsSpan(0, Tamanho - 1)) != codigo[Tamanho - 1] - '0')
        {
            return new LeituraEtiqueta(SituacaoLeitura.Ilegivel);
        }

        var plu = int.Parse(codigo.AsSpan(1, configuracao.TamanhoCodigo), Numeros.NumeroBr.Cultura);
        var bruto = long.Parse(codigo.AsSpan(Tamanho - 1 - configuracao.TamanhoValor, configuracao.TamanhoValor), Numeros.NumeroBr.Cultura);
        var valor = configuracao.PorValor ? bruto / 100m : bruto / 1000m;
        return new LeituraEtiqueta(SituacaoLeitura.Lida, new EtiquetaLida(codigo, plu, valor, configuracao.PorValor));
    }

    /// <summary>O DV do EAN-13 (pesos 1 e 3 da esquerda para a direita nos 12 primeiros dígitos).</summary>
    public static int DigitoVerificador(ReadOnlySpan<char> doze)
    {
        var soma = 0;
        for (var i = 0; i < doze.Length; i++)
        {
            soma += (doze[i] - '0') * (i % 2 == 0 ? 1 : 3);
        }

        return (10 - (soma % 10)) % 10;
    }
}
