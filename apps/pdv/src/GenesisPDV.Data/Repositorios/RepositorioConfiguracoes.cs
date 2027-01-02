using System.Text.Json;
using GenesisPDV.Core.Atalhos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Repositorios;

/// <summary>Chaves de <c>configuracoes</c> lidas pelo PDV (MD 3.1.2, coluna PDV = S).</summary>
public static class ChavesConfiguracao
{
    /// <summary>"Usa Produto Preço Volume": habilita as faixas por quantidade do produto e do grupo (mix modo grupo).</summary>
    public const string UsaPrecoVolume = "pdv.usa_preco_volume";

    /// <summary>
    /// Hora de corte do dia operacional (MD 1.2; D7, dono: 05:00 na empresa, ajustável por loja). Venda às 02:30 com corte
    /// 05:00 conta no dia anterior.
    /// </summary>
    public const string HoraCorteDiaOperacional = "geral.dia_operacional_hora_corte";

    /// <summary>Padrão do catálogo (<c>packages/shared/src/configuracoes.ts</c>; conferido pelo teste do PDV).</summary>
    public static readonly TimeOnly HoraCortePadrao = new(5, 0);

    // Caixa (Fase 1C, bloco C10a; PDV 8, 21). Os padrões repetem os do catálogo (conferidos pelo CicloOnlineTests).

    /// <summary>SolicitaAberturaCaixaPDV (8.1): ligada, a abertura com o fundo contado é obrigatória (O4).</summary>
    public const string SolicitaAberturaCaixa = "pdv.solicita_abertura_caixa";

    /// <summary>Rege todos os comprovantes de movimento de caixa, inclusive o da abertura (8.2).</summary>
    public const string ImprimeSangriaAutomaticamente = "pdv.imprime_sangria_automaticamente";

    public const string FechamentoCego = "pdv.fechamento_cego";
    public const string ToleranciaDiferencaCaixa = "pdv.tolerancia_diferenca_caixa";
    public const string PermiteRecontagem = "pdv.permite_recontagem";
    public const string ImprimeCalculadoNoFechamento = "pdv.imprime_calculado_no_fechamento";

    /// <summary>
    /// Mostra Calculado × Digitado × Diferença no PDV depois da contagem (O3 do dono: desligado; README › decisão 52).
    /// </summary>
    public const string FechamentoMostraConferencia = "pdv.fechamento_mostra_conferencia";

    public const string HorasAlertaSessao = "pdv.horas_alerta_sessao";
    public const string BloqueiaSessaoDiaAnterior = "pdv.bloqueia_sessao_dia_anterior";

    /// <summary>Configurações › Geral › Ativa (PDV 8.1): desligada é o modo implantação, e o PDV não abre caixa.</summary>
    public const string EmpresaAtiva = "geral.ativa";

    // Sangria, reforço e limite de gaveta (Fase 1C, bloco C10b; PDV 20, 21.6).

    /// <summary>
    /// "Valor limite para bloquear PDV e fazer sangria" (20.4): vazio ou 0 = sem limite. O5 do dono: sem limite no piloto
    /// (o padrão do catálogo é nulo).
    /// </summary>
    public const string ValorLimiteSangria = "pdv.valor_limite_sangria";

    /// <summary>Sangria não passa do dinheiro estimado na gaveta (20.1; O5 do dono: ligada, o padrão).</summary>
    public const string SangriaLimitadaAoSaldo = "pdv.sangria_limitada_ao_saldo";

    /// <summary>Filtro do resumo diário (21.6): <c>intervalo_dias</c> (padrão) ou <c>horario</c>.</summary>
    public const string ResumoDiarioModo = "pdv.resumo_diario_modo";

    public const string ResumoPorHorario = "horario";
    public const string ResumoPorDias = "intervalo_dias";

    // Venda real (Fase 1C, bloco C11a; PDV 16.7, 29.1, 30.6).

    /// <summary>Bloqueia a venda com saldo estimado negativo (29.1). O15 do dono: desligada, vende com aviso âmbar.</summary>
    public const string BloqueiaVendaSemEstoque = "pdv.bloqueia_venda_sem_estoque";

    /// <summary>"Valida Estoque" da aba Vendas, que o PDV também respeita (29.1).</summary>
    public const string ValidaEstoque = "vendas.valida_estoque";

    /// <summary>O bloqueio por saldo vale também offline (29.1; padrão desligado: offline vira só aviso).</summary>
    public const string BloqueioEstoqueOffline = "pdv.bloqueio_estoque_offline";

    /// <summary>A confirmação manual do PIX sempre pede o supervisor (16.7; O9b, padrão ligado).</summary>
    public const string PixManualExigeSupervisor = "pdv.pix_manual_exige_supervisor";

    /// <summary>Dias máximos sem sincronizar (30.6). O18 do dono: sem limite (o padrão do catálogo é nulo).</summary>
    public const string DiasMaxOffline = "pdv.dias_max_offline";

    /// <summary>
    /// Vazios trazidos voltam ao cliente no cancelamento da venda finalizada (decisão do dono D29; Fase 1C, C11b): a tela
    /// manda devolver os cascos e a nuvem estorna a entrada (a mesma chave da loja que o handler lê).
    /// </summary>
    public const string CancelamentoDevolveVazios = "pdv.cancelamento_devolve_vazios";

    /// <summary>
    /// Crédito dos cascos descontados na venda (F11 › V, C11c) que o operador dá sem o supervisor; 0 = sem teto
    /// (README › decisão 56; roadmap D38, decidida pelo dono: R$ 50,00).
    /// </summary>
    public const string DescontoCascosMaxSemSupervisor = "pdv.desconto_cascos_max_sem_supervisor";

    /// <summary>PDV 13.1: ligada, o cancelamento de item sempre pede a liberação do supervisor, mesmo com a permissão.</summary>
    public const string CancelarItemExigeSupervisor = "pdv.cancelar_item_exige_supervisor";

    public const decimal DescontoCascosMaxSemSupervisorPadrao = 50m;

    /// <summary>
    /// Guarda das variações (Fase 2, F2-B34; F2-Q2 = D44, decidida pelo dono em 05/11/2026: ligada): o código de
    /// uma variação e o pai "Com variações" com variação ativa são recusados (<c>GuardaVariacoes</c>); desligada, vende
    /// o pai.
    /// </summary>
    public const string RecusaProdutoComVariacoes = "pdv.recusa_produto_com_variacoes";

    /// <summary>
    /// F4 "Outras lojas" da pesquisa F2 (Fase 2, F2-B35; F2-Q12 = D53, sem resposta explícita do dono: vale a
    /// recomendação, ligada para qualquer operador): desligada, o F4 avisa sem consultar (a API também recusa).
    /// </summary>
    public const string ConsultaOutrasLojas = "pdv.consulta_outras_lojas";

    /// <summary>
    /// "Exibe estoque na busca" (PDV 10.3; MD 3.1.2, por loja; padrão ligada): a pesquisa F2 mostra a coluna do estoque
    /// estimado (Fase 2, F2-B36).
    /// </summary>
    public const string ExibeEstoqueBusca = "pdv.exibe_estoque_busca";

    /// <summary>
    /// "Altera Preço no PDV" (PDV 10.5; MD 3.1.2, por loja; padrão desligada): ligada, o <c>Ctrl+F6</c> altera o preço do
    /// item selecionado (Fase 3, F3-B16); desligada, a ação não aparece.
    /// </summary>
    public const string AlteraPrecoPdv = "pdv.altera_preco_pdv";

    /// <summary>
    /// "Orçamento no PDV" (PDV 24; por loja; padrão desligada; F3-B63): ligada, com o recurso da onda R5 e a tecla
    /// <c>pedidos_orcamentos</c> habilitada, o F9 importa o orçamento (e o <c>ORC</c> + código no campo da venda).
    /// </summary>
    public const string OrcamentoPdv = "pdv.orcamento_pdv";

    /// <summary>
    /// "Solicita o número do orçamento" no início da venda (PDV 24.1; só PDV; padrão desligada; F3-B63): só vale com a
    /// <see cref="OrcamentoPdv"/> também ligada.
    /// </summary>
    public const string SolicitaIdOrcamento = "vendas.solicita_id_orcamento";

    /// <summary>
    /// Aplica as promoções do cadastro no caixa (PDV 11.4; ERP 8.8; Fase 3, F3-B36; por loja, padrão desligada). O ERP só
    /// deixa ligar com todos os caixas na versão que as aplica (a trava do F3-B12).
    /// </summary>
    public const string Promocoes = "pdv.promocoes";

    /// <summary>
    /// Limite do preço digitado (PDV 10.4, 10.5; padrão R$ 9.999,99): acima dele, o preço digitado e o alterado pedem uma
    /// confirmação (F3-B16). Vazio = sem limite.
    /// </summary>
    public const string LimitePrecoDigitado = "pdv.limite_preco_digitado";

    /// <summary>
    /// "Troco máximo sem confirmação" (PDV 16.4; padrão R$ 500,00; 0.14.1): o troco acima dele pede a confirmação na tecla S.
    /// Vazio = sem limite; o teto do caixa (<c>Venda.TrocoTeto</c>) vale sempre.
    /// </summary>
    public const string TrocoMaximo = "pdv.troco_maximo";

    /// <summary>
    /// "Aviso de vencimento" (PDV 27.3; 10.10, regra 14; padrão desligada): ligada, o produto sem "Solicita Lote PDV" avisa
    /// ao ser incluído se o primeiro lote com saldo está vencido ou vence no prazo de <see cref="AvisoVencimentoDias"/>
    /// (Fase 3, F3-B20). Fora do <see cref="PadroesBool"/>: o padrão vai em <see cref="AvisoVencimentoPadrao"/>.
    /// </summary>
    public const string AvisoVencimento = "pdv.aviso_vencimento";

    public const bool AvisoVencimentoPadrao = false;

    /// <summary>
    /// "Aviso de vencimento + dias" (PDV 10.8, 27.3; padrão 30): o âmbar da lista dos lotes e do <c>Alt+V</c> vai de hoje
    /// até hoje + estes dias (10.10, regra 9; F3-B20).
    /// </summary>
    public const string AvisoVencimentoDias = "pdv.aviso_vencimento_dias";

    public const int AvisoVencimentoDiasPadrao = 30;

    /// <summary>
    /// "Limite Venda em Aberto" (PDV 29.3; D15 = F3-Q27 (A); Fase 3, F3-B23): o máximo de vendas suspensas ao mesmo tempo
    /// neste caixa. Nulo (o padrão) = sem limite; 0 = não deixa suspender.
    /// </summary>
    public const string LimiteVendaEmAberto = "pdv.limite_venda_em_aberto";

    /// <summary>
    /// "Limite de Valor de Vendas PDV" (PDV 29.3; D15 = F3-Q27 (A); Fase 3, F3-B24): o total da venda acima deste valor
    /// pede <c>pdv.venda.exceder_limite_valor</c> ao concluir. Nulo (o padrão) ou zero = sem limite.
    /// </summary>
    public const string LimiteValorVenda = "pdv.limite_valor_venda";

    /// <summary>
    /// "Exibe foto do produto no PDV" (PDV 9.1; SYNC 6.12; D101 = F3-Q31 (A); padrão desligada): ligada, o painel do item
    /// mostra a foto do produto que tem foto (Fase 3, F3-B24), do cache local de imagens; sem a imagem no cache e sem
    /// internet, o placeholder.
    /// </summary>
    public const string ExibeFotoProduto = "pdv.exibe_foto_produto";

    /// <summary>
    /// "Força Escolha do Vendedor" (PDV 15; MD 3.1.2, por loja; padrão desligada pela D28 = F3-Q10 (A)): ligada, o primeiro
    /// item da venda espera a escolha do vendedor (Fase 3, F3-B28).
    /// </summary>
    public const string ForcaEscolhaVendedor = "pdv.forca_escolha_vendedor";

    /// <summary>"Solicita Vendedor na Finalização" (PDV 15; padrão desligada): o <c>F10</c> da venda sem vendedor pede o vendedor.</summary>
    public const string SolicitaVendedorFinalizacao = "pdv.solicita_vendedor_finalizacao";

    /// <summary>"Atendente ao invés de Vendedor" (PDV 15; padrão desligada): só o rótulo, no caixa e no cupom.</summary>
    public const string AtendenteAoInvesVendedor = "pdv.atendente_ao_inves_vendedor";

    /// <summary>
    /// "Tipo de Balança" (PDV 10.6; padrão <c>valor</c>): o valor da etiqueta de balança é R$ com 2 casas (<c>valor</c>) ou
    /// kg com 3 casas (<c>peso</c>). Com <see cref="BalancaPrefixo"/>, <see cref="BalancaTamanhoCodigo"/> e
    /// <see cref="BalancaTamanhoValor"/>, o layout da etiqueta em vigor na loja (Fase 3, F3-B21).
    /// </summary>
    public const string TipoBalanca = "geral.tipo_balanca";

    /// <summary>O dígito que abre a etiqueta de balança (PDV 10.6; padrão <c>2</c>).</summary>
    public const string BalancaPrefixo = "geral.balanca_prefixo";

    /// <summary>Dígitos do PLU na etiqueta (PDV 10.6; 4 a 6, padrão 5).</summary>
    public const string BalancaTamanhoCodigo = "geral.balanca_tamanho_codigo";

    /// <summary>Dígitos do valor ou do peso na etiqueta (PDV 10.6; 5 ou 6, padrão 6).</summary>
    public const string BalancaTamanhoValor = "geral.balanca_tamanho_valor";

    /// <summary>
    /// "Comodato de vasilhame" (PDV 10.12 [PDV-2]; D84 = F3-Q13 (B); D210; padrão desligada, trava dura no 0.15.0): ligada,
    /// o caixa empresta cascos ao cliente identificado (Fase 3, F3-B40), com o termo em 2 vias e a baixa no F11 › V. Só
    /// com o recurso da onda R4 anunciado (o <c>venda.finalizada</c> v3); o dono liga depois do ok do contador (D210).
    /// </summary>
    public const string VasilhameComodato = "pdv.vasilhame_comodato";

    /// <summary>
    /// Cascos em comodato por cliente que o operador com <c>pdv.vasilhame.comodato</c> empresta sozinho (D84; padrão 6): o
    /// saldo do cliente depois do empréstimo, somando todos os cascos; acima, o supervisor libera (liberação
    /// <c>comodato</c>). 0 = todo empréstimo pede o supervisor.
    /// </summary>
    public const string VasilhameComodatoMaxPorCliente = "pdv.vasilhame_comodato_max_por_cliente";

    public const int VasilhameComodatoMaxPorClientePadrao = 6;

    /// <summary>
    /// "Vale só com conexão" (PDV 16.11; F3-Q18 = A; padrão desligada): ligada, o caixa sem resposta da nuvem recusa o vale;
    /// desligada, aceita o vale que conhece pelo espelho, com o saldo estimado (MD 4.5; F3-B46).
    /// </summary>
    public const string ValeExigeOnline = "pdv.vale_exige_online";

    /// <summary>
    /// "Vale exige os 4 dígitos" (D96; padrão ligada): o vale com <c>conferencia_hash</c> só paga com os dígitos certos
    /// (offline, conferidos no caixa; online, na reserva da nuvem, que lê a mesma chave).
    /// </summary>
    public const string ValeExigeConferencia = "pdv.vale_exige_conferencia";

    /// <summary>Dias para trocar depois da venda (D87 = 30; fora dele, <c>pdv.troca.fora_prazo</c>; F3-B47).</summary>
    public const string DiasValidadeCupomTroca = "pdv.dias_validade_cupom_troca";

    public const int DiasValidadeCupomTrocaPadrao = 30;

    /// <summary>
    /// "Imprime cupom de troca" (PDV 19.3; D95 = F3-Q24 (A), padrão desligada; F3-B49): ligada, o cupom de troca sai depois do
    /// cupom de toda venda; desligada, só a pedido (Ctrl+Shift+T logo após a venda ou na gestão de vendas).
    /// </summary>
    public const string ImprimeCupomTroca = "pdv.imprime_cupom_troca";

    /// <summary>Validade do vale emitido no caixa, em dias (D87 = 90; F3-B47).</summary>
    public const string ValeCompraValidadeDias = "pdv.vale_compra_validade_dias";

    public const int ValeCompraValidadeDiasPadrao = 90;

    /// <summary>Acima deste valor o vale exige o cliente identificado (padrão 0,00 = nunca; F3-B47).</summary>
    public const string ValeExigeClienteAcima = "pdv.vale_exige_cliente_acima";

    /// <summary>Combo devolvido por componente (padrão desligada: o combo volta inteiro; PDV 23.2; F3-B47).</summary>
    public const string TrocaKitParcial = "pdv.troca_kit_parcial";

    /// <summary>As frases do vale compra impresso (texto livre; F3-B47).</summary>
    public const string ValeFraseBloqueio = "vendas.vale_frase_bloqueio";

    public const string ValeRodape = "vendas.vale_rodape";

    // Crédito no caixa (PDV 16.8 a 16.10; SYNC 14.1; Fase 4, F4-B26): as chaves que a verificação local e a estimativa leem.

    /// <summary>"Crediário só com conexão" (padrão desligada): ligada, o caixa sem resposta da nuvem recusa a venda a prazo.</summary>
    public const string CrediarioExigeOnline = "pdv.crediario_exige_online";

    /// <summary>"Crediário exige a senha do cliente" (padrão desligada; o <c>pessoas.senha_hash</c> conferido no caixa).</summary>
    public const string CrediarioExigeSenhaCliente = "pdv.crediario_exige_senha_cliente";

    /// <summary>Dias do dia da venda até a primeira parcela da caderneta (1 a 365; padrão 30; PDV 16.8 item 6).</summary>
    public const string PrimeiroVencimentoDias = "pdv.primeiro_vencimento_dias";

    /// <summary>
    /// O limite do cliente cadastrado no caixa e ainda não confirmado pela nuvem (D206; padrão 0,00 = sem venda a prazo até
    /// a nuvem devolver a pessoa).
    /// </summary>
    public const string LimitePadraoClientePdv = "pdv.limite_padrao_cliente_pdv";

    /// <summary>O limite da pessoa sem <c>limite_compras</c> (ERP 9.7; padrão 0,00 = não compra a prazo).</summary>
    public const string LimiteCreditoPadrao = "financeiro.limite_credito_padrao";

    /// <summary>"Bloqueia a venda a prazo com parcela vencida há mais de N dias" (0 a 3650; padrão 30; PDV 16.8 item 4).</summary>
    public const string DiasBloqueioAtraso = "financeiro.dias_bloqueio_atraso";

    /// <summary>Juros ao mês, em % (padrão 0; ERP 14.4): o recebimento no caixa sugere os do dia.</summary>
    public const string JurosMesPct = "financeiro.juros_mes_pct";

    /// <summary>Multa por atraso, em % (até 2 %, CDC; padrão 0; ERP 14.4).</summary>
    public const string MultaPct = "financeiro.multa_pct";

    /// <summary>Padrões booleanos do catálogo das chaves de caixa.</summary>
    public static readonly IReadOnlyDictionary<string, bool> PadroesBool = new Dictionary<string, bool>(StringComparer.Ordinal)
    {
        [SolicitaAberturaCaixa] = true,
        [ImprimeSangriaAutomaticamente] = true,
        [FechamentoCego] = true,
        [PermiteRecontagem] = false,
        [ImprimeCalculadoNoFechamento] = false,
        [FechamentoMostraConferencia] = false,
        [BloqueiaSessaoDiaAnterior] = false,
        [EmpresaAtiva] = true,
        [SangriaLimitadaAoSaldo] = true,
        [BloqueiaVendaSemEstoque] = false,
        [ValidaEstoque] = false,
        [BloqueioEstoqueOffline] = false,
        [PixManualExigeSupervisor] = true,
        [CancelamentoDevolveVazios] = true,
        [CancelarItemExigeSupervisor] = false,
        [RecusaProdutoComVariacoes] = true,
        [ConsultaOutrasLojas] = true,
        [ExibeEstoqueBusca] = true,
        [AlteraPrecoPdv] = false,
        [OrcamentoPdv] = false,
        [SolicitaIdOrcamento] = false,
        [Promocoes] = false,
        [ExibeFotoProduto] = false,
        [ForcaEscolhaVendedor] = false,
        [SolicitaVendedorFinalizacao] = false,
        [AtendenteAoInvesVendedor] = false,
        [VasilhameComodato] = false,
        [ValeExigeOnline] = false,
        [ValeExigeConferencia] = true,
        [TrocaKitParcial] = false,
        [CrediarioExigeOnline] = false,
        [CrediarioExigeSenhaCliente] = false,
    };

    public const decimal ToleranciaPadrao = 0m;
    public const int HorasAlertaSessaoPadrao = 24;
}

/// <summary>De onde vem o valor que está valendo de uma regra da loja (MD 3.1.2: loja ?? empresa ?? padrão).</summary>
public enum OrigemConfiguracao
{
    /// <summary>A linha da loja do terminal (sobreposição por loja no ERP).</summary>
    Loja,

    /// <summary>A linha da empresa.</summary>
    Empresa,

    /// <summary>Nenhuma linha: vale o padrão do catálogo.</summary>
    Padrao,
}

/// <param name="Valor">O JSON da linha que vale (nulo na <see cref="OrigemConfiguracao.Padrao"/>).</param>
/// <param name="AtualizadoEm">Quando a linha foi alterada no ERP (nulo no padrão).</param>
public sealed record ValorConfiguracao(string Chave, string? Valor, OrigemConfiguracao Origem, DateTimeOffset? AtualizadoEm);

/// <summary>
/// Leitura do espelho <c>configuracoes</c> (MD 3.1.1, fluxo <c>configuracao</c>): a linha da loja do terminal prevalece
/// sobre a da empresa; sem linha (ou valor de outro tipo) vale o padrão do catálogo de chaves.
/// </summary>
public sealed class RepositorioConfiguracoes(IDbContextFactory<PdvDbContext> fabrica)
{
    /// <summary>O fluxo do pull que traz o espelho <c>configuracoes</c> (SYNC 6.1).</summary>
    public const string FluxoConfiguracao = "configuracao";

    public async Task<bool> ObterBoolAsync(string chave, Guid lojaId, bool padrao, CancellationToken ct = default) =>
        await ValorAsync(chave, lojaId, ct) is { } valor && Bool(valor) is { } b ? b : padrao;

    /// <summary>Chave do tipo hora (<c>"HH:MM"</c>, como o zod <c>hora</c> do catálogo); fora do formato vale o padrão.</summary>
    public async Task<TimeOnly> ObterHoraAsync(string chave, Guid lojaId, TimeOnly padrao, CancellationToken ct = default) =>
        await ValorAsync(chave, lojaId, ct) is { } valor && Texto(valor) is { } texto
        && TimeOnly.TryParseExact(texto, "HH:mm", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out var hora)
            ? hora
            : padrao;

    /// <summary>Chave de texto (as <c>umDe</c> do catálogo); fora do tipo ou fora de <paramref name="aceitos"/> vale o padrão.</summary>
    public async Task<string> ObterTextoAsync(string chave, Guid lojaId, string padrao, IReadOnlyCollection<string> aceitos, CancellationToken ct = default) =>
        await ValorAsync(chave, lojaId, ct) is { } valor && Texto(valor) is { } texto && aceitos.Contains(texto) ? texto : padrao;

    /// <summary>Chave de texto livre (as frases do vale, F3-B47); nula, vazia ou de outro tipo = nula.</summary>
    public async Task<string?> ObterTextoLivreAsync(string chave, Guid lojaId, CancellationToken ct = default) =>
        await ValorAsync(chave, lojaId, ct) is { } valor && Texto(valor) is { } texto && !string.IsNullOrWhiteSpace(texto) ? texto : null;

    /// <summary>Chave booleana do caixa com o padrão do catálogo (<see cref="ChavesConfiguracao.PadroesBool"/>).</summary>
    public Task<bool> ObterBoolAsync(string chave, Guid lojaId, CancellationToken ct = default) =>
        ObterBoolAsync(chave, lojaId, ChavesConfiguracao.PadroesBool[chave], ct);

    /// <summary>Chave do tipo dinheiro (texto <c>"0.00"</c> no catálogo; número também vale); nula ou inválida = padrão.</summary>
    public async Task<decimal?> ObterDinheiroAsync(string chave, Guid lojaId, decimal? padrao, CancellationToken ct = default)
    {
        if (await ValorAsync(chave, lojaId, ct) is not { } valor)
        {
            return padrao;
        }

        try
        {
            using var doc = JsonDocument.Parse(valor);
            var raiz = doc.RootElement;
            return raiz.ValueKind switch
            {
                JsonValueKind.Null => null,
                JsonValueKind.Number when raiz.TryGetDecimal(out var n) && n >= 0m => n,
                JsonValueKind.String when decimal.TryParse(raiz.GetString(), System.Globalization.NumberStyles.AllowDecimalPoint,
                    System.Globalization.CultureInfo.InvariantCulture, out var t) => t,
                _ => padrao,
            };
        }
        catch (JsonException)
        {
            return padrao;
        }
    }

    /// <summary>
    /// O layout da etiqueta de balança em vigor na loja (PDV 10.6; Fase 3, F3-B21): cada chave da linha da loja ou, sem
    /// ela, da empresa, com o padrão do catálogo quando falta ou vem fora do tipo. A combinação que não cabe em 13 dígitos
    /// (código 6 + valor 6, da empresa e da loja misturadas) fica como está: o leitor não a interpreta
    /// (<see cref="ConfiguracaoBalanca.Valida"/>; 10.10, regra 4).
    /// </summary>
    public async Task<ConfiguracaoBalanca> ConfiguracaoBalancaAsync(Guid lojaId, CancellationToken ct = default)
    {
        var padrao = ConfiguracaoBalanca.Padrao;
        var tipo = await ObterTextoAsync(ChavesConfiguracao.TipoBalanca, lojaId, ConfiguracaoBalanca.TipoValor,
            [ConfiguracaoBalanca.TipoValor, ConfiguracaoBalanca.TipoPeso], ct);
        var prefixo = await ObterTextoAsync(ChavesConfiguracao.BalancaPrefixo, lojaId, padrao.Prefixo, Digitos, ct);
        return new ConfiguracaoBalanca(
            tipo == ConfiguracaoBalanca.TipoValor,
            prefixo,
            await ObterInteiroAsync(ChavesConfiguracao.BalancaTamanhoCodigo, lojaId, padrao.TamanhoCodigo, ct),
            await ObterInteiroAsync(ChavesConfiguracao.BalancaTamanhoValor, lojaId, padrao.TamanhoValor, ct));
    }

    private static readonly string[] Digitos = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

    /// <summary>Chave inteira; fora do tipo vale o padrão.</summary>
    public async Task<int> ObterInteiroAsync(string chave, Guid lojaId, int padrao, CancellationToken ct = default)
    {
        if (await ValorAsync(chave, lojaId, ct) is not { } valor)
        {
            return padrao;
        }

        try
        {
            using var doc = JsonDocument.Parse(valor);
            return doc.RootElement.ValueKind == JsonValueKind.Number && doc.RootElement.TryGetInt32(out var n) ? n : padrao;
        }
        catch (JsonException)
        {
            return padrao;
        }
    }

    /// <summary>Chave inteira que pode ser nula (<c>pdv.dias_max_offline</c>): nula, ausente ou fora do tipo = <paramref name="padrao"/>.</summary>
    public async Task<int?> ObterInteiroOuNuloAsync(string chave, Guid lojaId, int? padrao, CancellationToken ct = default)
    {
        if (await ValorAsync(chave, lojaId, ct) is not { } valor)
        {
            return padrao;
        }

        try
        {
            using var doc = JsonDocument.Parse(valor);
            return doc.RootElement.ValueKind switch
            {
                JsonValueKind.Null => null,
                JsonValueKind.Number when doc.RootElement.TryGetInt32(out var n) => n,
                _ => padrao,
            };
        }
        catch (JsonException)
        {
            return padrao;
        }
    }

    /// <summary>
    /// O valor que está valendo de cada uma das <paramref name="chaves"/> e de onde ele vem (aba 7 Parâmetros da Central
    /// do PDV, bloco G11; spec 6.9 "definido no ERP"): a linha da loja do terminal, a da empresa ou, sem nenhuma, o padrão
    /// do catálogo (<see cref="ValorConfiguracao.Valor"/> nulo; quem mostra conhece o padrão). Uma consulta só, sem carregar
    /// as outras chaves. O valor é o JSON do espelho como veio da nuvem (quem lê de verdade continua sendo cada
    /// <c>Obter…Async</c>, que cai no padrão com o tipo errado).
    /// </summary>
    public async Task<IReadOnlyList<ValorConfiguracao>> ValoresEfetivosAsync(
        IReadOnlyCollection<string> chaves, Guid lojaId, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(chaves);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linhas = await db.Configuracoes.AsNoTracking()
            .Where(c => chaves.Contains(c.Chave) && c.ExcluidoEm == null && (c.Escopo == "empresa" || (c.Escopo == "loja" && c.LojaId == lojaId)))
            .Select(c => new { c.Chave, c.Escopo, c.Valor, c.AtualizadoEm })
            .ToListAsync(ct);
        return
        [
            .. chaves.Select(chave =>
            {
                var daChave = linhas.Where(l => l.Chave == chave).ToList();
                var linha = daChave.FirstOrDefault(l => l.Escopo == "loja") ?? daChave.FirstOrDefault(l => l.Escopo == "empresa");
                return linha is null
                    ? new ValorConfiguracao(chave, null, OrigemConfiguracao.Padrao, null)
                    : new ValorConfiguracao(chave, linha.Valor, linha.Escopo == "loja" ? OrigemConfiguracao.Loja : OrigemConfiguracao.Empresa, linha.AtualizadoEm);
            }),
        ];
    }

    /// <summary>
    /// O mapa de atalhos da loja do terminal (F3-B13; PDV 28.1; MD 3.10.2): as linhas vivas do espelho
    /// <c>atalhos_pdv</c> da empresa e da loja, montadas pelo <see cref="MapaAtalhos"/> do Core (a da loja sobre a da
    /// empresa, o padrão do catálogo para a ação sem linha). Uma consulta só, de poucas dezenas de linhas: a tela relê a
    /// cada pull.
    /// </summary>
    public async Task<MapaAtalhos> MapaAtalhosAsync(Guid lojaId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linhas = await db.Set<AtalhoPdvRegistro>().AsNoTracking()
            .Where(a => a.ExcluidoEm == null && (a.LojaId == null || a.LojaId == lojaId))
            .OrderBy(a => a.Id)
            .Select(a => new { a.LojaId, a.Acao, a.Tecla, a.Habilitado, a.Ordem })
            .ToListAsync(ct);
        return MapaAtalhos.Montar(linhas.Select(a => new LinhaAtalho(a.LojaId, a.Acao, a.Tecla, a.Habilitado, a.Ordem)), lojaId);
    }

    /// <summary>Quando as regras da loja desceram da nuvem pela última vez (o pull do fluxo <c>configuracao</c> com sucesso).</summary>
    public async Task<DateTimeOffset?> UltimoPullAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.EstadoSincronizacao.AsNoTracking().Where(e => e.Fluxo == FluxoConfiguracao)
            .Select(e => e.UltimoPullSucessoEm).FirstOrDefaultAsync(ct);
    }

    /// <summary>Valor JSON da linha da loja ou, sem ela, da empresa.</summary>
    private async Task<string?> ValorAsync(string chave, Guid lojaId, CancellationToken ct)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linhas = await db.Configuracoes.AsNoTracking()
            .Where(c => c.Chave == chave && c.ExcluidoEm == null && (c.Escopo == "empresa" || (c.Escopo == "loja" && c.LojaId == lojaId)))
            .ToListAsync(ct);
        var linha = linhas.FirstOrDefault(c => c.Escopo == "loja") ?? linhas.FirstOrDefault(c => c.Escopo == "empresa");
        return linha?.Valor;
    }

    private static string? Texto(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.ValueKind == JsonValueKind.String ? doc.RootElement.GetString() : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static bool? Bool(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.ValueKind switch
            {
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                _ => null,
            };
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
