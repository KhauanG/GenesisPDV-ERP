using System.Globalization;
using System.Text.Json;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Data.Repositorios;

namespace GenesisPDV.App.Servicos.Diagnostico;

/// <summary>O tipo de uma regra da loja, para mostrar o valor como o ERP mostra.</summary>
public enum TipoRegraLoja
{
    Booleano,
    Inteiro,
    Dinheiro,
    Hora,
    Opcoes,

    /// <summary>Texto livre (as frases do vale, F3-B47): aparece como está, sem as quebras de linha.</summary>
    Texto,

    /// <summary>
    /// Percentual decimal (os juros e a multa do crédito, F4-B26): "2,5%". Em texto ou o número legado (a 0036 só
    /// reescreve a multa acima de 2), como o caixa (<c>ObterDinheiroAsync</c>) e a nuvem (<c>baixas.ts</c>) o leem.
    /// </summary>
    Percentual,
}

/// <summary>
/// Uma regra da loja lida pelo PDV (as chaves de <see cref="ChavesConfiguracao"/>), como a aba 7 Parâmetros mostra: o
/// rótulo do ERP (<c>apps/erp-web/src/paginas/configuracoes/rotulos.ts</c>), o tipo, o padrão do catálogo (em JSON, como
/// em <c>packages/shared/src/configuracoes.ts</c>; <c>null</c> = sem valor), a aba do ERP onde se muda e, para o vazio, o
/// que ele quer dizer ("sem limite").
/// </summary>
public sealed record RotuloRegraLoja(
    string Chave, string Rotulo, TipoRegraLoja Tipo, string PadraoJson, string AbaErp, string? Vazio = null,
    IReadOnlyDictionary<string, string>? Opcoes = null);

/// <summary>Uma linha da aba 7 (só leitura): o rótulo, o valor que está valendo, de onde vem e onde mudar.</summary>
public sealed record RegraLojaExibida(string Chave, string Rotulo, string Valor, string Origem, string OndeMudar, bool ValorInvalido);

/// <summary>
/// Os rótulos das regras da loja que o PDV lê (Central do PDV, bloco G11; plano 4.5; PC-2; spec 6.9 "campos que vêm da
/// nuvem aparecem bloqueados com o texto definido no ERP"): toda chave de <see cref="ChavesConfiguracao"/> tem o seu (o
/// <c>CatalogoRotulosConfiguracaoTests</c> confere por reflexão; chave nova sem rótulo quebra o teste). O texto do valor
/// segue o tipo, e o valor de outro tipo (o caixa usa o padrão, como cada <c>Obter…Async</c>) aparece como o padrão com o
/// aviso. Nenhuma destas chaves é segredo (decisão 66: o que é segredo não desce ao PDV em claro), e as chaves internas
/// do terminal (<c>ChavesConfiguracaoTerminal.Internas</c>) não são regras da loja: nunca entram aqui.
/// </summary>
public static class CatalogoRotulosConfiguracao
{
    public const string AbaGeral = "Geral";
    public const string AbaParametros = "Parâmetros";
    public const string AbaPdv = "PDV";
    public const string AbaVendas = "Vendas";
    public const string AbaAvancado = "Avançado";
    public const string AbaValeCompra = "Vale compra";

    /// <summary>As abas do financeiro (F4-B26): as chaves delas são só da empresa (sem Lojas › Parâmetros).</summary>
    public const string AbaContasReceber = "Contas a receber";

    public const string AbaCreditoCliente = "Crédito do cliente";

    private static readonly Dictionary<string, string> ModosResumo = new(StringComparer.Ordinal)
    {
        [ChavesConfiguracao.ResumoPorDias] = "Intervalo de dias",
        [ChavesConfiguracao.ResumoPorHorario] = "Horário",
    };

    private static readonly Dictionary<string, string> TiposBalanca = new(StringComparer.Ordinal)
    {
        [Core.Vendas.ConfiguracaoBalanca.TipoPeso] = "Peso (kg)",
        [Core.Vendas.ConfiguracaoBalanca.TipoValor] = "Valor (R$)",
    };

    private static readonly Dictionary<string, string> PrefixosBalanca =
        Enumerable.Range(0, 10).Select(d => d.ToString(CultureInfo.InvariantCulture)).ToDictionary(d => d, d => d, StringComparer.Ordinal);

    /// <summary>Na ordem da tela: o que o caixa usa no dia a dia primeiro (abertura, fechamento, sangria, estoque, venda).</summary>
    public static IReadOnlyList<RotuloRegraLoja> Todos { get; } =
    [
        new(ChavesConfiguracao.EmpresaAtiva, "Ativa (Não = modo implantação: o PDV não abre caixa)", TipoRegraLoja.Booleano, "true", AbaGeral),
        new(ChavesConfiguracao.HoraCorteDiaOperacional, "Hora de corte do dia operacional", TipoRegraLoja.Hora, "\"05:00\"", AbaGeral),
        new(ChavesConfiguracao.SolicitaAberturaCaixa, "Solicita abertura de caixa no PDV", TipoRegraLoja.Booleano, "true", AbaParametros),
        new(ChavesConfiguracao.FechamentoCego, "Fechamento cego", TipoRegraLoja.Booleano, "true", AbaPdv),
        new(ChavesConfiguracao.ToleranciaDiferencaCaixa, "Tolerância de diferença no fechamento", TipoRegraLoja.Dinheiro, "\"0.00\"", AbaPdv),
        new(ChavesConfiguracao.PermiteRecontagem, "Permite recontagem no fechamento", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.FechamentoMostraConferencia, "Mostra o calculado × contado no PDV depois da contagem", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.ImprimeCalculadoNoFechamento, "Imprime o calculado no relatório de fechamento", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.HorasAlertaSessao, "Alerta de sessão aberta há mais de (h)", TipoRegraLoja.Inteiro, "24", AbaPdv),
        new(ChavesConfiguracao.BloqueiaSessaoDiaAnterior, "Bloqueia sessão de dia anterior", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.ImprimeSangriaAutomaticamente, "Imprime sangria automaticamente", TipoRegraLoja.Booleano, "true", AbaParametros),
        new(ChavesConfiguracao.ValorLimiteSangria, "Valor limite para bloquear o PDV e fazer sangria", TipoRegraLoja.Dinheiro, "null", AbaParametros, "desligado"),
        new(ChavesConfiguracao.SangriaLimitadaAoSaldo, "Sangria limitada ao saldo da gaveta", TipoRegraLoja.Booleano, "true", AbaPdv),
        new(ChavesConfiguracao.ResumoDiarioModo, "Resumo diário por", TipoRegraLoja.Opcoes, "\"intervalo_dias\"", AbaParametros, Opcoes: ModosResumo),
        new(ChavesConfiguracao.BloqueiaVendaSemEstoque, "Bloqueia venda sem estoque", TipoRegraLoja.Booleano, "false", AbaParametros),
        new(ChavesConfiguracao.ValidaEstoque, "Valida estoque (aba Vendas)", TipoRegraLoja.Booleano, "false", AbaVendas),
        new(ChavesConfiguracao.BloqueioEstoqueOffline, "Bloqueio de estoque também offline", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.UsaPrecoVolume, "Usa produto preço volume (atacarejo)", TipoRegraLoja.Booleano, "false", AbaParametros),
        new(ChavesConfiguracao.RecusaProdutoComVariacoes, "Recusa produto com variações no caixa", TipoRegraLoja.Booleano, "true", AbaParametros),
        new(ChavesConfiguracao.ConsultaOutrasLojas, "Consulta do estoque das outras lojas no caixa (F4)", TipoRegraLoja.Booleano, "true", AbaParametros),
        new(ChavesConfiguracao.ExibeEstoqueBusca, "Exibe estoque na busca", TipoRegraLoja.Booleano, "true", AbaParametros),
        new(ChavesConfiguracao.CancelarItemExigeSupervisor, "Cancelar item sempre pede supervisor", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.CancelamentoDevolveVazios, "Cancelar venda devolve os vazios trazidos", TipoRegraLoja.Booleano, "true", AbaPdv),
        new(ChavesConfiguracao.DescontoCascosMaxSemSupervisor, "Desconto pelos cascos sem supervisor até (R$ por venda)", TipoRegraLoja.Dinheiro, "\"50.00\"", AbaPdv, "sem teto"),
        new(ChavesConfiguracao.AlteraPrecoPdv, "Altera preço no PDV (Ctrl+F6)", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.LimitePrecoDigitado, "Limite de preço digitado (acima pede confirmação)", TipoRegraLoja.Dinheiro, "\"9999.99\"", AbaPdv, "sem limite"),
        // 0.14.1 (PDV 16.4): o troco acima do valor pede a confirmação na tecla S.
        new(ChavesConfiguracao.TrocoMaximo, "Troco máximo sem confirmação", TipoRegraLoja.Dinheiro, "\"500.00\"", AbaPdv, "sem limite"),
        // F3-B36 (PDV 11.4): as promoções do ERP › Produtos › Promoções no caixa.
        new(ChavesConfiguracao.Promocoes, "Aplica as promoções do cadastro no caixa", TipoRegraLoja.Booleano, "false", AbaPdv),
        // F3-B20 (PDV 10.8, 27.3): o aviso de vencimento do produto sem "Solicita Lote PDV" e o prazo do âmbar dos lotes.
        new(ChavesConfiguracao.AvisoVencimento, "Aviso de vencimento ao incluir o produto", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.AvisoVencimentoDias, "Aviso de vencimento + dias (lote a vencer em âmbar)", TipoRegraLoja.Inteiro, "30", AbaPdv),
        // F3-B23 (PDV 22.3, 29.3; D15): o máximo de vendas suspensas no caixa.
        new(ChavesConfiguracao.LimiteVendaEmAberto, "Limite de vendas em aberto (suspensas) por caixa", TipoRegraLoja.Inteiro, "null", AbaPdv, "sem limite"),
        // F3-B24 (PDV 29.3, 9.1; D15, D101): o limite de valor da venda e a foto no painel do item.
        new(ChavesConfiguracao.LimiteValorVenda, "Limite de valor de vendas PDV (acima pede supervisor)", TipoRegraLoja.Dinheiro, "null", AbaPdv, "sem limite"),
        new(ChavesConfiguracao.ExibeFotoProduto, "Exibe foto do produto no PDV", TipoRegraLoja.Booleano, "false", AbaPdv),
        // F3-B63 (PDV 24.1): o orçamento no caixa (F9 ou ORC + número) e a pergunta no início da venda.
        new(ChavesConfiguracao.OrcamentoPdv, "Orçamento PDV", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.SolicitaIdOrcamento, "Solicita o número do orçamento ao iniciar a venda", TipoRegraLoja.Booleano, "false", AbaVendas),
        // F3-B28 (PDV 15; D28): as três chaves do vendedor (desligadas por padrão: a loja não usa vendedor).
        new(ChavesConfiguracao.ForcaEscolhaVendedor, "Força escolha do vendedor", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.SolicitaVendedorFinalizacao, "Solicita vendedor na finalização", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.AtendenteAoInvesVendedor, "Atendente ao invés de vendedor", TipoRegraLoja.Booleano, "false", AbaPdv),
        // F3-B40 (PDV 10.12 [PDV-2]; D84, D210): o comodato de vasilhame (desligado até o ok do contador) e o limite por cliente.
        new(ChavesConfiguracao.VasilhameComodato, "Empréstimo de cascos (comodato)", TipoRegraLoja.Booleano, "false", AbaAvancado),
        new(ChavesConfiguracao.VasilhameComodatoMaxPorCliente, "Cascos em comodato por cliente sem o supervisor", TipoRegraLoja.Inteiro, "6", AbaAvancado),
        // F3-B46 (PDV 16.11; F3-Q18, D96): o vale só online e os 4 dígitos de conferência.
        new(ChavesConfiguracao.ValeExigeOnline, "Vale exige internet", TipoRegraLoja.Booleano, "false", AbaAvancado),
        new(ChavesConfiguracao.ValeExigeConferencia, "Vale exige o código de conferência", TipoRegraLoja.Booleano, "true", AbaAvancado),
        // F3-B47 (PDV 23; D87, D96): a troca no caixa (prazo do cupom, kit parcial, cliente no vale) e o vale impresso.
        new(ChavesConfiguracao.DiasValidadeCupomTroca, "Dias de validade do cupom de troca", TipoRegraLoja.Inteiro, "30", AbaPdv),
        // F3-B49 (PDV 19.3; D95): o cupom de troca automático em toda venda (desligado: só a pedido).
        new(ChavesConfiguracao.ImprimeCupomTroca, "Imprime cupom de troca", TipoRegraLoja.Booleano, "false", AbaPdv),
        new(ChavesConfiguracao.ValeCompraValidadeDias, "Validade do vale compra (dias)", TipoRegraLoja.Inteiro, "90", AbaPdv),
        new(ChavesConfiguracao.ValeExigeClienteAcima, "Vale exige cliente acima de (0 = nunca)", TipoRegraLoja.Dinheiro, "\"0.00\"", AbaAvancado, "nunca"),
        new(ChavesConfiguracao.TrocaKitParcial, "Troca parcial de kit", TipoRegraLoja.Booleano, "false", AbaAvancado),
        new(ChavesConfiguracao.ValeFraseBloqueio, "Frase de bloqueio do vale compra", TipoRegraLoja.Texto, "null", AbaValeCompra, "sem frase"),
        new(ChavesConfiguracao.ValeRodape, "Rodapé do vale compra", TipoRegraLoja.Texto, "null", AbaValeCompra, "sem rodapé"),
        // F3-B21 (PDV 10.6): o layout da etiqueta de balança (Configurações › Geral, grupo Balança).
        new(ChavesConfiguracao.TipoBalanca, "Tipo de balança", TipoRegraLoja.Opcoes, "\"valor\"", AbaGeral, Opcoes: TiposBalanca),
        new(ChavesConfiguracao.BalancaPrefixo, "Prefixo do EAN de balança", TipoRegraLoja.Opcoes, "\"2\"", AbaGeral, Opcoes: PrefixosBalanca),
        new(ChavesConfiguracao.BalancaTamanhoCodigo, "Dígitos do código (PLU)", TipoRegraLoja.Inteiro, "5", AbaGeral),
        new(ChavesConfiguracao.BalancaTamanhoValor, "Dígitos do valor", TipoRegraLoja.Inteiro, "6", AbaGeral),
        new(ChavesConfiguracao.PixManualExigeSupervisor, "PIX manual exige supervisor", TipoRegraLoja.Booleano, "true", AbaPdv),
        new(ChavesConfiguracao.DiasMaxOffline, "Dias máximos offline", TipoRegraLoja.Inteiro, "null", AbaPdv, "sem limite"),
        // F4-B26 (PDV 16.8 e 16.9; SYNC 14.1): o crédito no caixa (a base local; o pagamento a prazo vem no F4-B27).
        new(ChavesConfiguracao.CrediarioExigeOnline, "Crediário exige internet", TipoRegraLoja.Booleano, "false", AbaAvancado),
        new(ChavesConfiguracao.CrediarioExigeSenhaCliente, "Crediário exige senha do cliente", TipoRegraLoja.Booleano, "false", AbaAvancado),
        new(ChavesConfiguracao.PrimeiroVencimentoDias, "1º vencimento do crediário (dias)", TipoRegraLoja.Inteiro, "30", AbaAvancado),
        new(ChavesConfiguracao.LimitePadraoClientePdv, "Limite de crediário do cliente criado no caixa", TipoRegraLoja.Dinheiro, "\"0.00\"", AbaAvancado, "não compra a prazo"),
        new(ChavesConfiguracao.JurosMesPct, "Juros ao mês (%)", TipoRegraLoja.Percentual, "\"0\"", AbaContasReceber),
        new(ChavesConfiguracao.MultaPct, "Multa por atraso (%)", TipoRegraLoja.Percentual, "\"0\"", AbaContasReceber),
        new(ChavesConfiguracao.LimiteCreditoPadrao, "Limite de crédito padrão", TipoRegraLoja.Dinheiro, "\"0.00\"", AbaCreditoCliente, "não compra a prazo"),
        new(ChavesConfiguracao.DiasBloqueioAtraso, "Dias de atraso para bloquear o crédito", TipoRegraLoja.Inteiro, "30", AbaCreditoCliente),
    ];

    private static readonly Dictionary<string, RotuloRegraLoja> PorChave = Todos.ToDictionary(r => r.Chave, StringComparer.Ordinal);

    public static RotuloRegraLoja? De(string chave) => PorChave.GetValueOrDefault(chave);

    /// <summary>"ERP › Cadastros › Configurações › PDV (por loja: Lojas › Parâmetros)".</summary>
    public static string OndeMudar(RotuloRegraLoja rotulo)
    {
        ArgumentNullException.ThrowIfNull(rotulo);
        return rotulo.AbaErp == AbaVendas
            ? "ERP › Configurações › Vendas (a aba chega numa próxima versão do ERP)"
            : $"ERP › Cadastros › Configurações › {rotulo.AbaErp}" + ((rotulo.AbaErp == AbaGeral && rotulo.Chave == ChavesConfiguracao.EmpresaAtiva)
                || rotulo.AbaErp is AbaContasReceber or AbaCreditoCliente
                ? string.Empty
                : " (por loja: Lojas › Parâmetros)");
    }

    /// <summary>A linha da tela: o valor que está valendo (o da linha do espelho ou o padrão) em português e a origem.</summary>
    public static RegraLojaExibida Exibir(RotuloRegraLoja rotulo, ValorConfiguracao valor)
    {
        ArgumentNullException.ThrowIfNull(rotulo);
        ArgumentNullException.ThrowIfNull(valor);
        var origem = valor.Origem switch
        {
            OrigemConfiguracao.Loja => "definido no ERP para esta loja",
            OrigemConfiguracao.Empresa => "definido no ERP para a empresa",
            _ => "padrão do sistema (ninguém mudou no ERP)",
        };
        if (valor.Valor is { } json && Texto(rotulo, json) is { } texto)
        {
            return new RegraLojaExibida(rotulo.Chave, rotulo.Rotulo, texto, origem, OndeMudar(rotulo), false);
        }

        var padrao = Texto(rotulo, rotulo.PadraoJson) ?? "—";
        return valor.Valor is null
            ? new RegraLojaExibida(rotulo.Chave, rotulo.Rotulo, padrao, origem, OndeMudar(rotulo), false)
            : new RegraLojaExibida(rotulo.Chave, rotulo.Rotulo, $"{padrao} (o valor do ERP não é válido: vale o padrão)", origem, OndeMudar(rotulo), true);
    }

    /// <summary>
    /// O valor em JSON como texto de balcão; nulo se não é do tipo (o caixa usa o padrão). O <c>null</c> só vale nas chaves
    /// em que ele quer dizer algo (<see cref="RotuloRegraLoja.Vazio"/>: "desligado", "sem limite"); nas outras (as
    /// booleanas, as horas, a tolerância do fechamento) o caixa cai no padrão, e a tela mostra o padrão com o aviso.
    /// </summary>
    private static string? Texto(RotuloRegraLoja rotulo, string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var raiz = doc.RootElement;
            if (raiz.ValueKind == JsonValueKind.Null)
            {
                return rotulo.Vazio;
            }

            return rotulo.Tipo switch
            {
                TipoRegraLoja.Booleano => raiz.ValueKind switch
                {
                    JsonValueKind.True => "Sim",
                    JsonValueKind.False => "Não",
                    _ => null,
                },
                TipoRegraLoja.Inteiro => raiz.ValueKind == JsonValueKind.Number && raiz.TryGetInt32(out var n)
                    ? n.ToString(CultureInfo.InvariantCulture)
                    : null,
                TipoRegraLoja.Dinheiro => Dinheiro(raiz) is { } d ? (d == 0m && rotulo.Vazio is { } vazio ? $"R$ 0,00 ({vazio})" : $"R$ {NumeroBr.Dinheiro(d)}") : null,
                TipoRegraLoja.Percentual => Dinheiro(raiz) is { } pct
                    ? pct.ToString("0.####", CultureInfo.InvariantCulture).Replace('.', ',') + "%"
                    : null,
                TipoRegraLoja.Hora => raiz.ValueKind == JsonValueKind.String
                    && TimeOnly.TryParseExact(raiz.GetString(), "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var h)
                        ? h.ToString("HH:mm", CultureInfo.InvariantCulture)
                        : null,
                TipoRegraLoja.Texto => raiz.ValueKind == JsonValueKind.String
                    ? string.Join(' ', (raiz.GetString() ?? string.Empty).Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries)).Trim()
                    : null,
                _ => raiz.ValueKind == JsonValueKind.String && rotulo.Opcoes?.GetValueOrDefault(raiz.GetString() ?? string.Empty) is { } opcao ? opcao : null,
            };
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static decimal? Dinheiro(JsonElement raiz) => raiz.ValueKind switch
    {
        JsonValueKind.Number when raiz.TryGetDecimal(out var n) && n >= 0m => n,
        JsonValueKind.String when decimal.TryParse(raiz.GetString(), NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var t) && t >= 0m => t,
        _ => null,
    };
}
