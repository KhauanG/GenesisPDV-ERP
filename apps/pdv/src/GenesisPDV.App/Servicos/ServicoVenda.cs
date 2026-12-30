using System.Text.Json.Nodes;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Pessoas;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Fiscal;
using GenesisPDV.Fiscal.Validadores;
using GenesisPDV.Hardware.Gaveta;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Eventos;
using GenesisPDV.Sync.Protocolo;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Servicos;

public enum TipoResultadoEntrada
{
    Nada,
    ItemIncluido,
    MultiplicadorDefinido,
    AbrirPesquisa,

    /// <summary>Combo com alternativas: a tela abre o diálogo Montar combo (PDV 10.9.1).</summary>
    MontarCombo,

    /// <summary>O <c>ORC</c> + código lido no campo da venda importou o orçamento (PDV 24.1; F3-B63): a tela mostra o aviso.</summary>
    OrcamentoImportado,

    /// <summary>Produto com complementos, com o recurso da onda: a tela abre o diálogo dos complementos (PDV 10.2; F3-B15).</summary>
    EscolherComplementos,

    /// <summary>
    /// Produto genérico ou "Solicita preço PDV", com o recurso da onda: a tela abre o diálogo do preço (PDV 10.4; F3-B16).
    /// </summary>
    InformarPreco,

    /// <summary>Produto com "Solicita Lote PDV", com o recurso da onda: a tela abre a lista dos lotes (PDV 10.8; F3-B20).</summary>
    EscolherLote,

    /// <summary>
    /// Produto pesável, com o recurso da onda (PDV 10.7; 10.10, regras 5 e 6; F3-B21): a tela abre "Peso (kg)" (sem a
    /// quantidade digitada, <see cref="ResultadoEntrada.Multiplicador"/> nulo) ou vai direto à permissão do peso digitado.
    /// </summary>
    InformarPeso,
}

/// <summary>
/// O painel do item (PDV 9.1; Fase 3, F3-B24): a origem do preço, o lote com a <paramref name="SituacaoLote"/> (âmbar a
/// vencer, vermelho vencido) e o estoque estimado ou os combos montáveis. Tudo nulo sem o recurso da onda R3.
/// </summary>
public sealed record PainelItem(string? Origem, string? Lote, SituacaoValidade SituacaoLote, string? Estoque)
{
    public static readonly PainelItem Vazio = new(null, null, SituacaoValidade.Normal, null);
}

/// <summary>A foto do item no painel (F3-B24): o sha256 da variante e o arquivo do cache (nulo = placeholder).</summary>
public sealed record FotoItem(string Sha256, string? Caminho);

/// <summary>
/// Os lotes que a tela mostra (PDV 10.8, 27.3; F3-B20): os da regra 8 em ordem, o estoque da loja (o desempate do lote
/// digitado), o "hoje" no fuso da loja e o prazo do âmbar (<c>pdv.aviso_vencimento_dias</c>). O <see cref="Hoje"/> é o de
/// quando a lista abriu, só para o destaque: o vencido do <c>Enter</c> é o de agora (<see cref="ServicoVenda.LoteVencido"/>).
/// </summary>
public sealed record ListaLotes(IReadOnlyList<LoteCaixa> Lotes, Guid? EstoqueId, DateOnly Hoje, int DiasAviso)
{
    public SituacaoValidade Situacao(LoteCaixa lote) => RegrasLote.Situacao(lote?.Validade, Hoje, DiasAviso);
}

/// <param name="Combo">Combo a montar (<see cref="TipoResultadoEntrada.MontarCombo"/>), com a quantidade em <paramref name="Multiplicador"/>.</param>
/// <param name="Codigo">Código lido que originou o combo ou o produto com complementos.</param>
/// <param name="Resolvido">
/// Produto com complementos a escolher (<see cref="TipoResultadoEntrada.EscolherComplementos"/>) ou que pede o preço
/// (<see cref="TipoResultadoEntrada.InformarPreco"/>).
/// </param>
/// <param name="Etiqueta">A etiqueta de balança lida, quando a lista dos lotes abre para ela (PDV 10.6, 10.8; F3-B21).</param>
/// <param name="Peso">
/// O peso digitado já autorizado (PDV 10.7; F3-B21), que os diálogos seguintes (complementos, preço, lote) levam até a
/// inclusão.
/// </param>
public sealed record ResultadoEntrada(
    TipoResultadoEntrada Tipo,
    ItemVenda? Item = null,
    decimal? Multiplicador = null,
    string? TextoPesquisa = null,
    ComboResolvido? Combo = null,
    string? Codigo = null,
    ProdutoResolvido? Resolvido = null,
    EtiquetaLida? Etiqueta = null,
    AutorizacaoPeso? Peso = null,
    OrcamentoImportado? Orcamento = null);

public sealed record ResultadoFinalizacao(Venda Venda, long SequenciaEvento, string? TextoCupom, IReadOnlyList<string> Avisos);

/// <summary>Um pagamento da venda a cancelar e as formas de devolvê-lo (PDV 13.3; O22 do dono), a primeira é o padrão.</summary>
public sealed record PagamentoACancelar(PagamentoVenda Pagamento, IReadOnlyList<OpcaoEstorno> Opcoes);

/// <summary>
/// Desconto pelos cascos (F11 › V, C11c): o casco descontado (nulo quando a quantidade 0 tirou o desconto) ou, sem nada
/// aplicado, a <paramref name="ExigeLiberacao"/> — o texto do pedido ao supervisor (sem permissão ou acima do teto).
/// </summary>
public sealed record ResultadoCascosDescontados(CascoDescontado? Descontado, string? ExigeLiberacao);

/// <summary>
/// Cascos do item cheio respondidos com o comodato (PDV 10.12 [PDV-2]; F3-B40): o casco cobrado (nulo sem cobrança) ou,
/// sem nada aplicado, a <paramref name="ExigeLiberacao"/> — o texto do pedido ao supervisor (sem
/// <c>pdv.vasilhame.comodato</c> ou acima do limite por cliente).
/// </summary>
public sealed record ResultadoComodato(ItemVenda? Casco, string? ExigeLiberacao);

/// <summary>Baixa do comodato (F11 › V; F3-B40): os cascos baixados do saldo do cliente e o excedente que entrou como devolução.</summary>
public sealed record ResultadoBaixaComodato(decimal Baixados, decimal Excedente);

/// <summary>Cascos vazios que voltam ao cliente com a venda cancelada (D29, <c>pdv.cancelamento_devolve_vazios</c>).</summary>
public sealed record CascosADevolver(Guid ProdutoVasilhameId, string Descricao, decimal Quantidade);

/// <summary>A venda finalizada que a gestão de vendas vai cancelar (13.3), já conferida: da sessão aberta e paga.</summary>
/// <param name="Emprestados">
/// Os cascos que o cliente levou emprestados em comodato nesta venda (F3-B40): o cancelamento os desfaz na nuvem, e a tela
/// orienta a recolhê-los.
/// </param>
public sealed record CancelamentoPreparado(
    Venda Venda, IReadOnlyList<PagamentoACancelar> Pagamentos, IReadOnlyList<CascosADevolver> Vazios, IReadOnlyList<CascosADevolver>? Emprestados = null);

/// <summary>
/// Venda finalizada cancelada (13.3): o que foi gravado e o que o operador faz no balcão (<paramref name="Instrucoes"/>:
/// o dinheiro a devolver, a maquininha, o PIX e os cascos).
/// </summary>
public sealed record ResultadoCancelamentoFinalizada(
    Venda Venda,
    CancelamentoFinalizada Cancelamento,
    long SequenciaEvento,
    IReadOnlyList<string> Instrucoes,
    IReadOnlyList<string> Avisos);

/// <summary>Regras da tela de pagamento lidas ao abrir o F10 (PDV 16.7; O9b do dono).</summary>
public sealed record RegrasPagamento(bool PixManualExigeSupervisor)
{
    public static RegrasPagamento Padrao { get; } = new(true);
}

/// <summary>
/// PIX a confirmar (16.7): o BR Code estático com o valor (nulo sem chave PIX na loja, ou na forma sem "Gera QR Code
/// Pix": confirmação manual só com a chave impressa no balcão) e o <c>txid</c> (o número da venda).
/// </summary>
public sealed record PixPreparado(decimal Valor, string? Qrcode, string Txid, string? Chave);

/// <summary>
/// Caso de uso da venda no caixa: aplica a regra do <see cref="Venda"/> (Core) e grava no SQLite antes de a tela
/// mudar (PDV 32.3). A finalização grava venda + outbox num commit e só depois emite, imprime e abre a gaveta (17.1).
/// <para>
/// Fase 1C, bloco C11a: fim da D18 — o terminal ativado vende de verdade. A venda só começa com o caixa aberto (8.1) e
/// com o <c>venda.finalizada</c> anunciado pela nuvem (T13); as formas vêm do espelho <c>formas_pagamento</c> da loja
/// (C8b), com várias na mesma venda, o cartão na maquininha (16.5) e o PIX estático/manual (16.7); o comprovante sai com
/// os dados da loja; o CPF na nota e o cliente entram pelo F5 (O8); o saldo estimado avisa ou bloqueia (29.1, O15); e o
/// tempo máximo offline (30.6) só vale com a chave preenchida (O18: sem limite).
/// </para>
/// </summary>
public sealed partial class ServicoVenda(
    IRepositorioVendas repositorio,
    ICatalogoProdutos catalogo,
    IRelogio relogio,
    SessaoTerminal sessao,
    IEmissorDocumento emissor,
    ServicoImpressao impressao,
    ServicoGaveta gaveta,
    RepositorioTerminal terminal,
    IServicoSincronizacao sincronizacao,
    ILogger<ServicoVenda> log,
    CatalogoLocal formas,
    ConsultasVendaLocal consultas,
    RepositorioConfiguracoes configuracoes,
    RepositorioCaixa repositorioCaixa,
    PromocoesLocal promocoes,
    RepositorioPessoasLocais pessoasLocais,
    ServicoCaixa? caixa = null,
    CacheImagens? imagens = null,
    LogotiposCupom? logotipos = null,
    RepositorioVales? vales = null,
    ConsultasOnline? consultasOnline = null)
{
    /// <summary>Forma Dinheiro do catálogo de demonstração (só existe nele; o terminal real usa as formas do espelho).</summary>
    public static readonly FormaPagamentoInfo Dinheiro = new(
        Guid.Parse("019a0004-0000-7000-8000-000000000001"), "Dinheiro", "01", "dinheiro", PermiteTroco: true, AbreGaveta: true);

    /// <summary>PDV 8.1, 8.3: nenhum item entra antes de abrir o caixa.</summary>
    public const string MensagemCaixaFechado = "Caixa fechado: abra o caixa (pelo login) antes de vender.";

    /// <summary>
    /// Venda sem sessão de caixa que não pôde entrar na aberta (C11a): a nuvem recusaria o <c>venda.finalizada</c> sem
    /// <c>sessao_caixa_id</c>; o cancelamento dela sai sem evento.
    /// </summary>
    public const string MensagemVendaSemSessao =
        "Esta venda foi montada sem caixa aberto (antes da atualização): abra o caixa, ou cancele-a (Shift+F4) e refaça.";

    public const string MensagemSemFormaDinheiro = "Nenhuma forma de pagamento do tipo Dinheiro nesta loja (ERP › Formas de pagamento).";
    public const string MensagemDocumentoInvalido = "CPF ou CNPJ inválido: confira os dígitos.";
    public const string MensagemClienteInativo = "Cliente inativo no cadastro: não pode ser escolhido.";

    /// <summary>Vendas paradas pelo ciclo online (hardware alterado, regressão, token recusado; SYNC 20.5, 22.1).</summary>
    public const string MensagemTerminalBloqueado = "Vendas bloqueadas: veja o aviso de sincronização na barra (chame o gerente ou o suporte).";

    /// <summary>SYNC 8.6 (C15): a nuvem espera eventos que o caixa não tem mais; o supervisor declara em F11 › S.</summary>
    public static string MensagemLacuna(string faixa) =>
        $"Vendas bloqueadas: lacuna de eventos {faixa} (o caixa não tem mais estes eventos). Chame o supervisor para declarar a lacuna em F11 › S.";

    public Venda? Atual { get; private set; }

    public bool VendaAberta => Atual is { Aberta: true };

    /// <summary>Hora corrigida do caixa (a dos fatos da venda, SYNC 12.3): base do horário do PIX que o operador digita.</summary>
    public DateTimeOffset Agora => relogio.Agora;

    /// <summary>Fuso da loja do terminal (MD 1.2).</summary>
    public TimeZoneInfo Fuso => Core.Comum.DiaOperacional.ObterFuso(sessao.FusoHorario);

    private Operador Operador => sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");

    private decimal Limite => Operador.LimiteDescontoEfetivoPct;

    /// <summary>
    /// Limite do operador para dar o desconto: o dele com a permissão (<c>pdv.venda.desconto_item</c> ou
    /// <c>pdv.venda.desconto_total</c>, PDV 12.2), 0% sem ela (todo desconto pede a liberação do supervisor).
    /// </summary>
    public decimal LimiteDoDesconto(string permissao) => Operador.Tem(permissao) ? Limite : 0m;

    /// <summary>Regras do pagamento relidas a cada F10 (o pull pode mudar a chave no meio do turno).</summary>
    public RegrasPagamento RegrasPagamento { get; private set; } = RegrasPagamento.Padrao;

    /// <summary>
    /// Aviso âmbar do saldo (PDV 29.1; O15 do dono): o último item incluído deixou o saldo estimado negativo. A tela mostra
    /// numa faixa própria; a próxima inclusão o refaz.
    /// </summary>
    public string? AvisoEstoque { get; private set; }

    /// <summary>
    /// O aviso do lote da última inclusão (PDV 10.8, 27.3; F3-B20): "Lote não cadastrado", o saldo do lote menor que o da
    /// venda (regra 13) ou o vencimento do produto sem "Solicita Lote PDV" (regra 14). Só avisa; nulo sem aviso. O do
    /// saldo é refeito quando a quantidade de uma linha com lote muda (<see cref="ReavaliarSaldoLoteAsync"/>).
    /// </summary>
    public string? AvisoLote { get; private set; }

    /// <summary>O <see cref="AvisoLote"/> é de um lote vencido (vermelho); senão, âmbar.</summary>
    public bool AvisoLoteVencido { get; private set; }

    /// <summary>O lote do <see cref="AvisoLote"/> quando ele é o do saldo (regra 13); nulo nos outros avisos.</summary>
    private Guid? _avisoSaldoDoLote;

    /// <summary>
    /// Produtos liberados pelo supervisor para vender sem estoque (29.1, <c>pdv.venda.vender_sem_estoque</c>), cada um
    /// amarrado ao login do operador e à venda: a da tela, ou — quando o bloqueio foi no primeiro item — a próxima que
    /// esse mesmo login abrir com o produto. A venda que abre sem o produto, outro login (logout, troca de operador) e o
    /// fim da venda descartam a liberação: ela nunca passa para outra venda sem o supervisor.
    /// </summary>
    private readonly List<LiberacaoEstoque> _semEstoqueLiberados = [];

    /// <param name="Login">O <see cref="Operador"/> do login que pediu (a referência muda a cada login).</param>
    /// <param name="VendaId">A venda da liberação; nula enquanto espera a venda que o item vai abrir.</param>
    private sealed record LiberacaoEstoque(Guid ProdutoId, Operador Login, Guid? VendaId);

    private bool SemEstoqueLiberado(Guid produtoId, Venda venda) =>
        _semEstoqueLiberados.Any(l => l.ProdutoId == produtoId && ReferenceEquals(l.Login, sessao.Operador)
                                      && (l.VendaId == venda.Id || (l.VendaId is null && venda.Id == Guid.Empty)));

    /// <summary>
    /// Venda nova aberta (número reservado): as liberações à espera, do mesmo login e de produtos que ela inclui, passam a
    /// ser dela; as demais são descartadas.
    /// </summary>
    private void AmarrarLiberacoesEstoque(Guid vendaId, IReadOnlyCollection<Guid> produtos)
    {
        var pendentes = _semEstoqueLiberados.Where(l => l.VendaId is null).ToList();
        _semEstoqueLiberados.RemoveAll(l => l.VendaId != vendaId);
        _semEstoqueLiberados.AddRange(pendentes
            .Where(l => ReferenceEquals(l.Login, sessao.Operador) && produtos.Contains(l.ProdutoId))
            .Select(l => l with { VendaId = vendaId }));
    }

    /// <summary>
    /// A venda da queda que ficou suspensa no login de outro operador (PDV 32.3; F3-B23): a tela avisa e a recuperação
    /// (<c>Ctrl+Shift+Espaço</c> ou F12) a traz de volta. Nulo quando nada foi suspenso no último <see cref="RecuperarAsync"/>.
    /// </summary>
    public Venda? SuspensaNoLogin { get; private set; }

    /// <summary>
    /// Reabre a venda que estava na tela quando o PDV caiu (PDV 32.3). Com o recurso da onda R3, a de outro operador não
    /// reabre: fica suspensa (32.3: "não se perde e aparece na gestão de vendas"), fora do limite de vendas em aberto, e
    /// <see cref="SuspensaNoLogin"/> a diz à tela. A que não se suspende (pagamento eletrônico lançado, nenhum item ativo)
    /// reabre como antes.
    /// </summary>
    public async Task<bool> RecuperarAsync(CancellationToken ct = default)
    {
        SuspensaNoLogin = null;
        Atual = await repositorio.ObterVendaAtualAsync(ct);
        if (Atual is null)
        {
            return false;
        }

        await RegistrarProdutosAsync(Atual, ct);
        var daQueda = Atual;
        if (await SuspenderDeOutroOperadorAsync(daQueda, ct))
        {
            SuspensaNoLogin = daQueda;
            return false;
        }

        // O preço parcelado confirmado e não pago (a queda veio entre o "Confirmar" e a maquininha, F3-B18) não fica na venda
        // recuperada: sem o pagamento parcelado, os preços voltam aos do F8, gravados antes de a tela abrir.
        var totalParcelado = Atual.Total;
        if (Atual.VoltarDoPrecoParcelado())
        {
            await repositorio.SalvarEmAndamentoAsync(
                Atual,
                AuditoriaParcelado(Atual, TipoPrecoVenda.Parcelado, totalParcelado, Atual.Total,
                    $"Preço parcelado desfeito na venda {Atual.NumeroExibicao} (recuperada sem o pagamento parcelado)", null, null),
                ct);
        }

        var vinculada = await VincularSessaoSeAusenteAsync(ct);
        await ConhecerVendedorAsync(Atual, ct);
        log.LogWarning("Venda {Numero} recuperada após interrupção ({Itens} itens)", Atual.NumeroExibicao, Atual.QtdItens);
        await terminal.RegistrarAuditoriaAsync("venda_recuperada", Operador.Id, "venda", Atual.Id,
            $"Venda {Atual.NumeroExibicao} recuperada após interrupção" + (vinculada ? " e incluída na sessão de caixa aberta" : string.Empty), ct: ct);
        return true;
    }

    /// <summary>
    /// A venda em andamento sem sessão de caixa (montada no terminal real da 1B, que vendia sem caixa, D18) entra na
    /// sessão aberta (Fase 1C, C11a): é gravada com o <c>sessao_caixa_id</c> antes de seguir. Sem sessão aberta (ou com
    /// pagamento lançado), fica como está: não finaliza (<see cref="MensagemVendaSemSessao"/>) e o cancelamento sai sem
    /// evento. O terminal sem o serviço de caixa (testes antigos) não tem sessão e segue como antes.
    /// </summary>
    private async Task<bool> VincularSessaoSeAusenteAsync(CancellationToken ct)
    {
        if (caixa is null || Atual is not { Aberta: true, SessaoCaixaId: null } venda || sessao.SessaoCaixaId is not { } sessaoId
            || venda.PagamentosAtivos.Any())
        {
            return false;
        }

        // Decisão 89: a sessão com a conferência do fechamento já mostrada não recebe venda (mudaria o calculado dela).
        if (await repositorioCaixa.ConferenciaMostradaAsync(sessaoId, ct) is not null)
        {
            return false;
        }

        venda.VincularSessaoCaixa(sessaoId);
        await repositorio.SalvarEmAndamentoAsync(venda, ct: ct);
        log.LogWarning("Venda {Numero} sem sessão de caixa incluída na sessão {Sessao}", venda.NumeroExibicao, sessaoId);
        return true;
    }

    /// <summary>Relê do banco a venda atual (depois de um erro inesperado a tela volta ao que está gravado).</summary>
    public async Task RecarregarAsync(CancellationToken ct = default)
    {
        if (Atual is not null)
        {
            var emVigor = Atual.PromocoesEmVigor;
            Atual = await repositorio.ObterVendaAtualAsync(ct);
            if (Atual is not null)
            {
                await RegistrarProdutosAsync(Atual, ct, emVigor);
            }
        }
    }

    /// <summary>
    /// A venda relida do banco é reconstituída com o snapshot da primeira inclusão de cada produto
    /// (<c>produtos_venda_snapshot</c>), nunca com o espelho atual: um pull no meio da venda não muda os itens já
    /// incluídos (PDV 11.3.1, 32.3). Produto sem snapshot (venda gravada antes da tabela) vem do espelho e as linhas
    /// dele ficam com o preço gravado.
    /// </summary>
    /// <param name="emVigor">
    /// As promoções (a lista e a hora) em vigor na venda antes da releitura; nulas na venda que volta de uma queda ou da
    /// suspensão, em que valem as do cadastro na hora da última linha incluída (F3-B36).
    /// </param>
    private async Task RegistrarProdutosAsync(Venda venda, CancellationToken ct, PromocoesDaVenda? emVigor = null)
    {
        var snapshots = await repositorio.ObterSnapshotsAsync(venda.Id, ct);
        var comSnapshot = snapshots.Select(s => s.Produto.Id).ToHashSet();
        var semSnapshot = new List<ProdutoVenda>();
        foreach (var id in venda.Itens.Select(i => i.ProdutoId).Distinct().Where(id => !comSnapshot.Contains(id)))
        {
            if (await catalogo.ObterAsync(id, ct) is { } produto)
            {
                semSnapshot.Add(produto);
            }
        }

        venda.RegistrarProdutos(snapshots, semSnapshot, relogio.Agora, sessao.UsaPrecoVolume, sessao.Operador?.LimiteDescontoEfetivoPct);
        // A suspensa também: ela é registrada antes de voltar à tela.
        if (venda.Aberta || venda.Status == StatusVenda.Suspensa)
        {
            venda.RetomarPromocoes(emVigor ?? new PromocoesDaVenda(await PromocoesDaLojaAsync(ct), venda.UltimaInclusaoEm));
        }
    }

    /// <summary>As promoções que o caixa aplica (PDV 11.4; F3-B36); vazia com <c>pdv.promocoes</c> desligada na loja.</summary>
    private async Task<IReadOnlyList<Promocao>> PromocoesDaLojaAsync(CancellationToken ct) =>
        sessao.Identidade is { } identidade && await configuracoes.ObterBoolAsync(ChavesConfiguracao.Promocoes, identidade.LojaId, ct)
            ? await promocoes.ListaAsync(ct)
            : [];

    /// <summary>As promoções de item que valem agora nesta loja, para as telas de preço (a da forma só vale no pagamento).</summary>
    public async Task<IReadOnlyList<Promocao>> PromocoesDeItemVigentesAsync(CancellationToken ct = default)
    {
        var (agora, fuso, loja) = (relogio.Agora, Fuso, sessao.Identidade?.LojaId ?? Guid.Empty);
        return (await PromocoesDaLojaAsync(ct))
            .Where(p => p.Regra is not RegraPromocao.FormaPagamento && p.ValeEm(agora, fuso, loja))
            .ToList();
    }

    /// <summary>
    /// Os produtos do filtro "Promoção" da pesquisa F2 (PDV 10.3; F3-B36): os que uma promoção de item vigente atinge e os
    /// com o promocional do cadastro vigente.
    /// </summary>
    public async Task<IReadOnlyCollection<Guid>> ProdutosEmPromocaoAsync(CancellationToken ct = default)
    {
        var ids = (await promocoes.ProdutosAtingidosAsync(await PromocoesDeItemVigentesAsync(ct), ct)).Keys.ToHashSet();
        ids.UnionWith(await formas.ComPromocionalVigenteAsync(relogio.Agora, ct));
        return ids;
    }

    /// <summary>
    /// A oferta "pagar tudo no PIX com 5%" (PDV 11.4; F3-Q9, D80; F3-B36) ao escolher a <paramref name="forma"/>; nula
    /// quando não há promoção dela para esta venda.
    /// </summary>
    public OfertaFormaPagamento? OfertaDaForma(FormaPagamentoInfo forma) => Atual?.PreverPromocaoDaForma(forma, relogio.Agora);

    /// <param name="pesquisaSoNumeros">
    /// A "pesquisa só por números" do terminal (configuração do terminal): letras são recusadas
    /// (<see cref="MensagemPesquisaSoNumeros"/>), e os dígitos que não acham produto (parte do código: "7891149", "44") abrem
    /// a pesquisa só por números com eles, em vez do "Produto não encontrado" (quem só tem o teclado numérico não tem o F2).
    /// </param>
    public async Task<ResultadoEntrada> ProcessarEntradaAsync(
        string texto, decimal? multiplicadorPendente, CancellationToken ct = default, bool pesquisaSoNumeros = false)
    {
        var entrada = EntradaCodigo.Interpretar(texto, multiplicadorPendente);
        if (entrada.Tipo == TipoEntrada.Decrementar && await ReducaoDoUltimoExigeLiberacaoAsync(ct) is { } reducao)
        {
            throw reducao;
        }

        // O crachá do supervisor (U + código, F3-B27) lido no campo da venda: recusado, em vez de abrir a pesquisa com ele.
        if (entrada.Tipo == TipoEntrada.Pesquisa && Cracha.EhCracha(entrada.Codigo) && await RecursoDaOndaAsync(ct))
        {
            throw new RegraNegocioException(Cracha.MensagemNaVenda);
        }

        // O vale (VC… com o DV certo, F3-B46) lido no campo da venda: vai para o pagamento, em vez da pesquisa.
        if (entrada.Codigo is { } lidoVale && Core.Vales.CodigoVale.ConferirVale(lidoVale).Valido && await ValeDisponivelAsync(ct))
        {
            throw new RegraNegocioException(MensagemValeNoCampo);
        }

        // O cupom de troca (CT… com o DV certo, F3-B47) lido no campo da venda: a troca é pelo Ctrl+T.
        if (entrada.Codigo is { } lidoCupom && Core.Vales.CodigoVale.ConferirCupomTroca(lidoCupom).Valido && await TrocaDisponivelAsync(ct))
        {
            throw new RegraNegocioException(MensagemCupomTrocaNoCampo);
        }

        // O orçamento (ORC + código, F3-B63) lido no campo da venda: importa, em vez de procurar o produto.
        if (entrada.Codigo is { } lidoOrcamento && !entrada.ComMultiplicador && EhCodigoOrcamento(lidoOrcamento) && await OrcamentoDisponivelAsync(ct))
        {
            return new ResultadoEntrada(TipoResultadoEntrada.OrcamentoImportado, Orcamento: await ImportarOrcamentoAsync(lidoOrcamento, ct));
        }

        switch (entrada.Tipo)
        {
            case TipoEntrada.Vazia:
                return new ResultadoEntrada(TipoResultadoEntrada.Nada);
            case TipoEntrada.Invalida:
                throw new RegraNegocioException(entrada.Mensagem ?? "Entrada inválida.");
            case TipoEntrada.DefinirMultiplicador:
                return new ResultadoEntrada(TipoResultadoEntrada.MultiplicadorDefinido, Multiplicador: entrada.Quantidade);
            case TipoEntrada.Pesquisa when pesquisaSoNumeros && !SoDigitos(entrada.Codigo):
                throw new RegraNegocioException(MensagemPesquisaSoNumeros);
            case TipoEntrada.Pesquisa:
                return new ResultadoEntrada(TipoResultadoEntrada.AbrirPesquisa, TextoPesquisa: entrada.Codigo);
            case TipoEntrada.Incrementar or TipoEntrada.Decrementar:
                var alterado = await ExecutarAsync(
                    v => v.IncrementarUltimoItem(entrada.Tipo == TipoEntrada.Incrementar ? 1 : -1, Limite), null, ct, (v, item) => Afetados(v, item));
                await ReavaliarSaldoLoteAsync(alterado, ct);
                return new ResultadoEntrada(TipoResultadoEntrada.ItemIncluido, alterado);
        }

        var codigo = entrada.Codigo!;
        var encontrados = await catalogo.ResolverAsync(codigo, ct);
        // PDV 10.2 passo 3 (F3-B21): sem o código exato, a etiqueta de balança, antes do "não encontrado" e da pesquisa.
        if (encontrados.Count == 0 && await LerEtiquetaAsync(codigo, ct) is { } leitura)
        {
            if (entrada.ComMultiplicador)
            {
                throw new RegraNegocioException(LeitorEtiqueta.MensagemComMultiplicador);
            }

            return leitura.Situacao == SituacaoLeitura.Ilegivel
                ? throw new EtiquetaIlegivelException()
                : await IncluirEtiquetaAsync(leitura.Etiqueta!, ct);
        }

        if (encontrados.Count == 0 && pesquisaSoNumeros && SoDigitos(codigo))
        {
            // O multiplicador digitado ("3*44") vale para o produto escolhido na pesquisa.
            return new ResultadoEntrada(TipoResultadoEntrada.AbrirPesquisa, Multiplicador: entrada.Quantidade, TextoPesquisa: codigo);
        }

        if (encontrados.Count == 0)
        {
            throw new RegraNegocioException($"Produto não encontrado: {codigo}");
        }

        return await IncluirResolvidoAsync(encontrados[0], entrada.Quantidade, codigo, null, ct, entrada.ComMultiplicador);
    }

    /// <summary>
    /// A etiqueta de balança (PDV 10.6; F3-B21) no layout em vigor na loja (<see cref="RepositorioConfiguracoes.ConfiguracaoBalancaAsync"/>),
    /// só com o recurso da onda R3 (sem ele, o caixa vende como o 0.13.0: o código segue para o "Produto não encontrado").
    /// Nulo = não é etiqueta (outro prefixo ou tamanho, ou o layout código 6 + valor 6, que não cabe: 10.10, regra 4). A
    /// consulta de preço (<c>Ctrl+L</c>, F3-B26) lê a etiqueta por aqui, como a venda.
    /// </summary>
    public async Task<LeituraEtiqueta?> LerEtiquetaAsync(string codigo, CancellationToken ct = default)
    {
        if (codigo.Length != LeitorEtiqueta.Tamanho || sessao.Identidade is not { } identidade || !await RecursoDaOndaAsync(ct))
        {
            return null;
        }

        var leitura = LeitorEtiqueta.Ler(codigo, await configuracoes.ConfiguracaoBalancaAsync(identidade.LojaId, ct));
        return leitura.Situacao == SituacaoLeitura.NaoEtiqueta ? null : leitura;
    }

    /// <summary>
    /// O item da etiqueta lida (PDV 10.6; 10.10, regras 1 a 3; F3-B21): o produto pelo PLU (sem ele, "Produto não
    /// encontrado"), as recusas antes de qualquer diálogo e, no produto com "Solicita Lote PDV", a lista dos lotes (10.10,
    /// regra 3: o lote segue igual). A quantidade é sempre a da etiqueta.
    /// </summary>
    public async Task<ResultadoEntrada> IncluirEtiquetaAsync(EtiquetaLida etiqueta, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(etiqueta);
        var resolvido = await catalogo.ResolverPluAsync(etiqueta.Plu, ct)
                        ?? throw new RegraNegocioException($"Produto não encontrado: {etiqueta.Codigo}");
        if (resolvido.ExigeVariacao && GuardaVariacoes.Motivo(resolvido, await RecusaProdutoComVariacoesAsync(ct)) is { } recusa)
        {
            throw new RegraNegocioException(recusa);
        }

        // As recusas que não dependem do lote (10.10, regra 3) antes da lista dos lotes: a etiqueta zerada ou o produto de
        // preço zero não chamam o supervisor à toa para liberar o lote vencido. A inclusão confere de novo.
        var snapshot = Atual is { Aberta: true } venda ? venda.ProdutosRegistrados.FirstOrDefault(p => p.Id == resolvido.Produto.Id) : null;
        Venda.ValidarEtiqueta(resolvido.Produto, etiqueta, snapshot);
        if (await PedeLoteAsync(resolvido.Produto, ct))
        {
            return new ResultadoEntrada(TipoResultadoEntrada.EscolherLote, Codigo: etiqueta.Codigo, Resolvido: resolvido, Etiqueta: etiqueta);
        }

        var item = await IncluirAsync(resolvido, 1m, etiqueta.Codigo, OrigemEntradaItem.Etiqueta, ct, etiqueta: etiqueta);
        return new ResultadoEntrada(TipoResultadoEntrada.ItemIncluido, item);
    }

    /// <summary>
    /// Inclui o produto resolvido (código lido ou pesquisa): combo com alternativas devolve <see cref="TipoResultadoEntrada.MontarCombo"/>
    /// para a tela abrir o diálogo; combo sem alternativas entra direto com os padrões (PDV 10.9.1).
    /// </summary>
    /// <param name="quantidadeDigitada">
    /// A quantidade veio digitada (<c>qtd*código</c>, o multiplicador pendente, também na pesquisa; o <c>Ctrl+Enter</c> da
    /// pesquisa ainda não existe no caixa, D128): no produto pesável ela é o peso digitado (10.10, regra 6); sem ela, a
    /// tela pede o peso.
    /// </param>
    /// <param name="peso">O peso digitado já autorizado (a volta da tela depois do peso e da permissão; F3-B21).</param>
    /// <param name="pesoDaBalanca">
    /// A <paramref name="quantidade"/> é o peso estável lido na balança do caixa (PDV 10.7; F3-B22): não pede o peso de
    /// novo nem a permissão, e o item entra com <c>origem_entrada = 'balanca'</c> e <c>peso_digitado = false</c>.
    /// </param>
    public async Task<ResultadoEntrada> IncluirResolvidoAsync(
        ProdutoResolvido resolvido,
        decimal quantidade,
        string? codigo,
        string? origemEntrada = null,
        CancellationToken ct = default,
        bool quantidadeDigitada = false,
        AutorizacaoPeso? peso = null,
        bool pesoDaBalanca = false)
    {
        ArgumentNullException.ThrowIfNull(resolvido);
        if (pesoDaBalanca)
        {
            // O peso da balança vale só no pesável com o recurso da onda (o mesmo portão do diálogo) e na faixa do peso
            // digitado (> 0, 3 casas, até 9.999,999; o mínimo da balança já ficou na pesagem); nunca junto do digitado.
            if (peso is not null || origemEntrada != OrigemEntradaItem.Balanca || !await PedePesoAsync(resolvido.Produto, ct))
            {
                throw new RegraNegocioException("Peso da balança: só no produto pesado no caixa.");
            }

            if (RegrasPeso.MotivoPesoInvalido(quantidade) is { } motivo)
            {
                throw new RegraNegocioException(motivo);
            }
        }

        // F2-B34 (D44): o código de uma variação e o pai com variação ativa, pelo bipe e pela pesquisa, antes de abrir a venda.
        if (resolvido.ExigeVariacao && GuardaVariacoes.Motivo(resolvido, await RecusaProdutoComVariacoesAsync(ct)) is { } recusa)
        {
            throw new RegraNegocioException(recusa);
        }

        if (resolvido.Produto.EhKit)
        {
            var combo = await catalogo.ObterComboAsync(resolvido.Produto.Id, ct)
                        ?? throw new RegraNegocioException($"{resolvido.Produto.Descricao}: composição do combo não encontrada — procure o gerente.");
            if (combo.ExigeEscolha)
            {
                return new ResultadoEntrada(TipoResultadoEntrada.MontarCombo, Multiplicador: quantidade, Combo: combo, Codigo: codigo);
            }

            var linhas = await IncluirComboAsync(combo, combo.EscolhasPadrao, quantidade, codigo, origemEntrada, ct);
            return new ResultadoEntrada(TipoResultadoEntrada.ItemIncluido, linhas[0]);
        }

        // PDV 10.7 (F3-B21, F3-B22): o produto pesável, com o recurso da onda, pede o peso antes dos outros diálogos (a
        // quantidade deles é o peso): o da balança do caixa ou, sem ela, o digitado com a permissão; sem o recurso, entra
        // com a quantidade do campo, como o 0.13.0.
        if (peso is null && !pesoDaBalanca && await PedePesoAsync(resolvido.Produto, ct))
        {
            return new ResultadoEntrada(TipoResultadoEntrada.InformarPeso, Multiplicador: quantidadeDigitada ? quantidade : null, Codigo: codigo,
                Resolvido: resolvido);
        }

        // PDV 10.2 (F3-B15): o diálogo dos complementos só com o recurso da onda (o venda.finalizada v2 anunciado no último
        // handshake, F3-B4); sem ele, o produto "com complementos" vende como antes, sem diálogo (D43 até a R3).
        if (RegrasComplementos.TemComplementos(resolvido.Produto) && await ComplementosDisponiveisAsync(ct))
        {
            return new ResultadoEntrada(TipoResultadoEntrada.EscolherComplementos, Multiplicador: quantidade, Codigo: codigo, Resolvido: resolvido, Peso: peso);
        }

        // PDV 10.4 (F3-B16): o diálogo do preço do genérico e do "Solicita preço PDV" também só com o recurso da onda (a tela
        // grava o preco_alterado, uma ação nova de auditoria); sem ele, vende pelo cadastro e o de preço zero é recusado,
        // como antes. O com complementos que pede preço abre o dos complementos primeiro, e o do preço depois. O produto de
        // preço zero sem as marcas abre o mesmo diálogo para quem tem pdv.venda.alterar_preco (tabela da PDV 10.1); sem a
        // permissão, segue para a recusa "Produto sem preço — procure o supervisor".
        // F3-B74: o item do orçamento válido aberto pela importação já tem o preço (o do orçamento), sem o diálogo.
        if (PedePrecoNaInclusao(resolvido.Produto, quantidade) && await RecursoDaOndaAsync(ct))
        {
            return new ResultadoEntrada(TipoResultadoEntrada.InformarPreco, Multiplicador: quantidade, Codigo: codigo, Resolvido: resolvido, Peso: peso);
        }

        // PDV 10.8 (F3-B20): a lista dos lotes, depois dos complementos e do preço (a tela confere de novo no fim deles).
        if (await PedeLoteAsync(resolvido.Produto, ct))
        {
            return new ResultadoEntrada(TipoResultadoEntrada.EscolherLote, Multiplicador: quantidade, Codigo: codigo, Resolvido: resolvido, Peso: peso);
        }

        var item = await IncluirAsync(resolvido, quantidade, codigo, origemEntrada, ct, pesoDigitado: peso);
        return new ResultadoEntrada(TipoResultadoEntrada.ItemIncluido, item);
    }

    /// <summary>
    /// O produto pede o preço na inclusão (PDV 10.1 e 10.4; F3-B16): o genérico e o "Solicita preço PDV"; e o de preço zero
    /// sem as marcas quando o operador tem <c>pdv.venda.alterar_preco</c> ("trata como Solicita preço PDV"). O portão do
    /// recurso da onda fica com quem chama.
    /// </summary>
    public bool PedePrecoNoCaixa(ProdutoVenda produto) => Venda.PedePreco(produto, LiberaSemPreco);

    /// <summary>
    /// Esta inclusão abre o diálogo do preço (<see cref="PedePrecoNoCaixa"/>), fora o item do orçamento válido no diálogo da
    /// importação (F3-B74; README › decisão 145): ele entra com o preço do orçamento, e o Core recusa o preço digitado junto.
    /// O portão único da leitura (<see cref="IncluirResolvidoAsync"/>) e da tela que encadeia o preço depois de outro
    /// diálogo (os complementos). O portão do recurso da onda fica com quem chama.
    /// </summary>
    public bool PedePrecoNaInclusao(ProdutoVenda produto, decimal quantidade) =>
        PedePrecoNoCaixa(produto) && ItemOrcamentoDaInclusao(produto, quantidade) is not { MantemPreco: true };

    /// <summary>O operador logado tem <c>pdv.venda.alterar_preco</c>: o preço do produto sem preço (PDV 10.1).</summary>
    private bool LiberaSemPreco => sessao.Operador?.Tem(PermissoesPdv.AlterarPreco) == true;

    /// <summary>
    /// O caixa escolhe complementos (PDV 10.2; F3-B15): a nuvem anunciou o <c>venda.finalizada</c> v2 no último handshake
    /// (<c>RecursoDisponivel</c>, F3-B4; na demonstração, sempre). Sem handshake depois da atualização, não.
    /// </summary>
    public Task<bool> ComplementosDisponiveisAsync(CancellationToken ct = default) =>
        repositorioCaixa.RecursoDisponivelAsync("venda.finalizada", FabricaEventos.VersaoVendaFinalizadaComplementos, ct);

    /// <summary>
    /// O recurso da onda R3 (<c>venda.finalizada</c> v2 anunciado no último handshake; F3-B4; na demonstração, sempre): o
    /// portão das telas do F3-B16 (o preço digitado, o <c>Ctrl+F6</c> e o F6 › 3) e do <c>F8</c> (F3-B17), que gravam ações
    /// novas de auditoria (<c>preco_alterado</c>, <c>acrescimo_total</c>, <c>tipo_preco_alterado</c>; Padrões da Fase 3).
    /// </summary>
    public Task<bool> RecursoDaOndaAsync(CancellationToken ct = default) =>
        repositorioCaixa.RecursoDisponivelAsync(Sync.Push.RecursoNuvem.OndaR3.Tipo, Sync.Push.RecursoNuvem.OndaR3.Versao, ct);

    /// <summary>
    /// A inclusão pede o lote (PDV 10.8; 10.10, regra 12; F3-B20): o produto com "Solicita Lote PDV" que o operador inclui
    /// (fora do combo), só com o recurso da onda R3 (a tela grava a auditoria <c>lote_vencido_liberado</c> e a liberação
    /// <c>lote_vencido</c>); sem ele, vende sem lote, como o 0.13.0 (a nuvem baixa pelo FEFO, D48).
    /// </summary>
    public async Task<bool> PedeLoteAsync(ProdutoVenda produto, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(produto);
        return produto.SolicitaLote && !produto.EhKit && await RecursoDaOndaAsync(ct);
    }

    /// <summary>
    /// A inclusão pede o peso (PDV 10.7; 10.10, regras 5 e 6; F3-B21): o produto pesável (<c>balanca_tipo = 'peso'</c> com
    /// unidade fracionável), fora do combo, só com o recurso da onda R3 (a tela grava a auditoria <c>peso_digitado</c> e a
    /// liberação <c>peso_manual</c>); sem ele, entra com a quantidade do campo, como o 0.13.0. Com a balança do caixa
    /// configurada (F3-B22, D129), a tela lê o peso nela; sem ela ou com a falha de comunicação, o peso é digitado.
    /// </summary>
    public async Task<bool> PedePesoAsync(ProdutoVenda produto, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(produto);
        return produto.Pesavel && !produto.EhKit && await RecursoDaOndaAsync(ct);
    }

    /// <summary>O operador logado digita o peso sem PIN (<c>pdv.venda.peso_manual</c>; 10.10, regra 6).</summary>
    public bool DigitaPeso => sessao.Operador?.Tem(PermissoesPdv.PesoManual) == true;

    /// <summary>"Hoje" para o vencimento (10.10, regra 9): a data do calendário no fuso da loja, no relógio corrigido.</summary>
    public DateOnly Hoje => RegrasLote.Hoje(relogio.Agora, Fuso);

    /// <summary>
    /// O lote está vencido agora (10.10, regras 9 e 10), pelo <see cref="Hoje"/> do relógio e não pelo da lista aberta:
    /// a lista aberta às 23h59 e o <c>Enter</c> às 00h01 pedem a liberação, como o Core (<c>Venda.AdicionarItem</c>) exige.
    /// </summary>
    public bool LoteVencido(LoteItem lote) => RegrasLote.Vencido(lote?.Validade, Hoje);

    /// <summary>O operador logado vende o lote vencido só com o motivo (<c>pdv.venda.vender_vencido</c>; regra 10).</summary>
    public bool VendeVencido => sessao.Operador?.Tem(PermissoesPdv.VenderVencido) == true;

    /// <summary>Os lotes do produto para a lista da inclusão (regra 8), em ordem.</summary>
    public Task<ListaLotes> LotesDoProdutoAsync(Guid produtoId, CancellationToken ct = default) => ListaLotesAsync(produtoId, ct);

    /// <summary>Os lotes de todos os produtos para o <c>Alt+V</c> Produtos vencidos (PDV 27.3; regra 8), em ordem.</summary>
    public Task<ListaLotes> LotesDaLojaAsync(CancellationToken ct = default) => ListaLotesAsync(null, ct);

    private async Task<ListaLotes> ListaLotesAsync(Guid? produtoId, CancellationToken ct)
    {
        var daLoja = await formas.LotesAsync(produtoId, ct);
        var lista = daLoja.EstoqueId is { } estoque ? RegrasLote.DaLista(daLoja.Lotes, estoque) : [];
        return new ListaLotes(lista, daLoja.EstoqueId, Hoje, await DiasAvisoVencimentoAsync(ct));
    }

    /// <summary><c>pdv.aviso_vencimento_dias</c> da loja (padrão 30; o catálogo aceita de 1 a 365).</summary>
    private async Task<int> DiasAvisoVencimentoAsync(CancellationToken ct) =>
        sessao.Identidade is { } identidade
            ? Math.Clamp(await configuracoes.ObterInteiroAsync(ChavesConfiguracao.AvisoVencimentoDias, identidade.LojaId, ChavesConfiguracao.AvisoVencimentoDiasPadrao, ct), 1, 365)
            : ChavesConfiguracao.AvisoVencimentoDiasPadrao;

    /// <summary>
    /// <c>Ctrl+F6</c> (PDV 10.5; F3-B16): <c>pdv.altera_preco_pdv</c> ligada na loja e o recurso da onda; senão a ação não
    /// aparece (fora da barra, e a tecla bipa).
    /// </summary>
    public async Task<bool> AlterarPrecoDisponivelAsync(CancellationToken ct = default) =>
        await AlteraPrecoNaLojaAsync(ct) && await RecursoDaOndaAsync(ct);

    /// <summary>
    /// Só a chave <c>pdv.altera_preco_pdv</c> da loja (sem o recurso da onda): a tela separa as duas causas no F1 (a chave
    /// desligada é da loja; sem o recurso, a ação nem existe nesta versão).
    /// </summary>
    public async Task<bool> AlteraPrecoNaLojaAsync(CancellationToken ct = default) =>
        sessao.Identidade is { } identidade
        && await configuracoes.ObterBoolAsync(ChavesConfiguracao.AlteraPrecoPdv, identidade.LojaId, ct);

    /// <summary><c>pdv.limite_preco_digitado</c> da loja (padrão R$ 9.999,99; vazio = sem limite), PDV 10.4.</summary>
    public async Task<decimal?> LimitePrecoDigitadoAsync(CancellationToken ct = default) =>
        sessao.Identidade is { } identidade
            ? await configuracoes.ObterDinheiroAsync(ChavesConfiguracao.LimitePrecoDigitado, identidade.LojaId, RegrasPrecoManual.LimitePadrao, ct)
            : RegrasPrecoManual.LimitePadrao;

    /// <summary><c>pdv.consulta_outras_lojas</c> da loja do terminal (F2-B35; padrão do catálogo: ligada).</summary>
    public async Task<bool> ConsultaOutrasLojasLigadaAsync(CancellationToken ct = default) =>
        sessao.Identidade is { } identidade
            ? await configuracoes.ObterBoolAsync(ChavesConfiguracao.ConsultaOutrasLojas, identidade.LojaId, ct)
            : ChavesConfiguracao.PadroesBool[ChavesConfiguracao.ConsultaOutrasLojas];

    /// <summary>
    /// <c>pdv.recusa_produto_com_variacoes</c> da loja do terminal (padrão do catálogo: ligada); a consulta e a tabela de
    /// preços (F3-B26) seguem a mesma chave.
    /// </summary>
    public async Task<bool> RecusaProdutoComVariacoesAsync(CancellationToken ct = default) =>
        sessao.Identidade is { } identidade
            ? await configuracoes.ObterBoolAsync(ChavesConfiguracao.RecusaProdutoComVariacoes, identidade.LojaId, ct)
            : ChavesConfiguracao.PadroesBool[ChavesConfiguracao.RecusaProdutoComVariacoes];

    /// <summary>Inclui o combo com as escolhas do diálogo Montar combo (ou os padrões), PDV 10.9.1.</summary>
    public async Task<IReadOnlyList<ItemVenda>> IncluirComboAsync(
        ComboResolvido combo,
        IReadOnlyList<int> escolhas,
        decimal quantidade,
        string? codigoLido,
        string? origemEntrada = null,
        CancellationToken ct = default)
    {
        var agora = relogio.Agora;
        LimparAvisoLote();
        // F3-B74: o combo do orçamento importado, aberto pela importação, entra com o preço dele.
        var orcamento = ItemOrcamentoDaInclusao(combo.Kit, quantidade);
        await AbrirVendaSeNecessarioAsync(v => Afetados(v, v.AdicionarCombo(combo, escolhas, quantidade, codigoLido, agora, orcamento: orcamento)), ct);
        return await ExecutarAsync(
            v => v.AdicionarCombo(combo, escolhas, quantidade, codigoLido, agora, origemEntrada, orcamento), null, ct, (v, linhas) => Afetados(v, linhas));
    }

    /// <summary>Preço de 1 combo (sem acréscimos) para o diálogo Montar combo, no relógio corrigido da venda (30.5).</summary>
    public decimal PrecoKit(ComboResolvido combo)
    {
        ArgumentNullException.ThrowIfNull(combo);
        return Venda.PrecoKit(combo.Kit, relogio.Agora);
    }

    /// <summary>O item é de produto cheio retornável: a tela pergunta os cascos trazidos (PDV 10.12).</summary>
    public bool ExigeCascos(ItemVenda item) => Atual is { } v && v.ExigeCascos(item);

    /// <summary>Registra os cascos trazidos; os faltantes viram item do casco ao preço do vasilhame.</summary>
    public async Task<ItemVenda?> RegistrarCascosAsync(int sequenciaCheio, decimal trazidos, CancellationToken ct = default)
    {
        var venda = Atual ?? throw new RegraNegocioException("Não há venda em andamento.");
        var cheio = venda.ObterItem(sequenciaCheio);
        var produto = venda.ProdutosRegistrados.FirstOrDefault(p => p.Id == cheio.ProdutoId);
        var cascoId = produto?.VasilhameProdutoId ?? throw new RegraNegocioException($"O item {sequenciaCheio} não é de produto retornável.");
        var casco = await catalogo.ObterAsync(cascoId, ct)
                    ?? throw new RegraNegocioException("Casco (vasilhame) do produto não está no catálogo local — procure o gerente.");
        return await ExecutarAsync(
            v => v.RegistrarCascosTrazidos(sequenciaCheio, trazidos, casco, relogio.Agora),
            (v, _) => [new RegistroAuditoria("cascos_trazidos", Operador.Id, "item_venda", cheio.Id,
                $"Item {sequenciaCheio}: {trazidos:0} cascos trazidos de {v.Cascos(sequenciaCheio).Devidos:0} devidos")],
            ct);
    }

    /// <summary>
    /// Desconto na venda atual pelo valor do casco (F11 › V com a venda em andamento; PDV 10.12, O14 do dono; C11c): os
    /// vazios além dos devidos viram desconto no total (origem <c>cliente</c>) e entrada pelo bloco <c>vasilhames</c>. A
    /// quantidade substitui a anterior do mesmo casco; 0 tira o desconto. Aumentar o crédito exige
    /// <c>pdv.venda.desconto_total</c> e, acima de <c>pdv.desconto_cascos_max_sem_supervisor</c> (R$ 50,00 por venda no
    /// padrão; 0 = sem teto), o supervisor (README › decisão 56; roadmap D38, decidida pelo dono): sem a
    /// <paramref name="liberacao"/>, nada muda e o resultado diz o que a tela pede. O serviço confere, sem confiar só na
    /// tela; reduzir ou tirar não pede nada. Auditado localmente como os cascos trazidos (a venda sobe com o operador e o
    /// crédito); com a liberação, também a auditoria <c>liberacao</c> e a linha <c>desconto_cascos</c> de <c>liberacoes</c>.
    /// </summary>
    public async Task<ResultadoCascosDescontados> DescontarCascosAsync(
        Guid produtoVasilhameId,
        int quantidade,
        LiberacaoConcedida? liberacao = null,
        CancellationToken ct = default)
    {
        if (Atual is not { } venda)
        {
            throw new RegraNegocioException("Não há venda em andamento.");
        }

        if (liberacao is not null && !liberacao.Supervisor.Tem(PermissoesPdv.DescontoTotal))
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão para dar desconto no total.");
        }

        var casco = await catalogo.ObterAsync(produtoVasilhameId, ct)
                    ?? throw new RegraNegocioException(ServicoCaixa.MensagemVasilhameInvalido);
        var agora = relogio.Agora;
        var credito = venda.DescontoCascosCom(casco, quantidade, agora);
        if (liberacao is null && credito > venda.DescontoCascos)
        {
            if (!Operador.Tem(PermissoesPdv.DescontoTotal))
            {
                return new ResultadoCascosDescontados(null, $"Desconto dos cascos de R$ {NumeroBr.Dinheiro(credito)} (sem permissão de desconto)");
            }

            var teto = sessao.Identidade is { } identidade
                ? await configuracoes.ObterDinheiroAsync(
                    ChavesConfiguracao.DescontoCascosMaxSemSupervisor, identidade.LojaId, ChavesConfiguracao.DescontoCascosMaxSemSupervisorPadrao, ct)
                : ChavesConfiguracao.DescontoCascosMaxSemSupervisorPadrao;
            if (teto is > 0m && credito > teto)
            {
                return new ResultadoCascosDescontados(
                    null, $"Desconto dos cascos de R$ {NumeroBr.Dinheiro(credito)} (sem supervisor: até R$ {NumeroBr.Dinheiro(teto.Value)})");
            }
        }

        var core = liberacao is null
            ? null
            : new Liberacao(liberacao.Supervisor.Id, liberacao.Supervisor.LimiteDescontoPct, liberacao.Motivo, liberacao.ConcedidaEm,
                liberacao.Supervisor.Master);
        var descontado = await ExecutarAsync(
            v => v.DescontarCascos(casco, quantidade, agora, core),
            (v, r) =>
            {
                var texto = r is null
                    ? $"Desconto dos cascos {casco.Descricao} retirado da venda {venda.NumeroExibicao}"
                    : $"{r.Quantidade} casco(s) {r.Descricao} descontado(s) na venda {venda.NumeroExibicao}: R$ {r.Valor:N2}";
                var registro = new RegistroAuditoria("cascos_descontados", Operador.Id, "venda", v.Id,
                    texto + (core is null ? string.Empty : " liberado pelo supervisor"), core?.SupervisorId);
                return core is null || r is null
                    ? [registro]
                    : [registro, LiberacaoDesconto("vendas", v.Id, $"Desconto dos cascos de R$ {v.DescontoCascos:N2}", "desconto_cascos", v.DescontoCascos, core)];
            },
            ct);
        return new ResultadoCascosDescontados(descontado, null);
    }

    // ---------------------------------------------------------------- comodato (PDV 10.12 [PDV-2]; D84; F3-B40)

    /// <summary>
    /// O "Emprestar cascos" aparece no diálogo dos cascos (PDV 10.12 [PDV-2]; F3-B40): a chave
    /// <c>pdv.vasilhame_comodato</c> ligada (D210: depois do ok do contador), a nuvem anunciou o <c>venda.finalizada</c> v3
    /// (a onda R4, F3-B53; na demonstração, sempre) e a venda tem o cliente cadastrado (o CPF na nota sem cadastro não
    /// basta). Sem isso, o diálogo é o de antes.
    /// </summary>
    public async Task<bool> ComodatoDisponivelAsync(CancellationToken ct = default) =>
        Atual is { ClienteId: not null }
        && await ChaveComodatoAsync(ct)
        && await repositorioCaixa.RecursoDisponivelAsync("venda.finalizada", FabricaEventos.VersaoVendaFinalizadaComodato, ct);

    /// <summary>
    /// A baixa do comodato no F11 › V com a venda (F3-B40): <see cref="BaixaComodatoHabilitadaAsync"/> e a venda com o
    /// cliente cadastrado. O saldo dele decide se o destino aparece.
    /// </summary>
    public async Task<bool> BaixaComodatoDisponivelAsync(CancellationToken ct = default) =>
        Atual is { ClienteId: not null } && await BaixaComodatoHabilitadaAsync(ct);

    /// <summary>
    /// A baixa do comodato neste caixa (F3-B40): a chave ligada e o recurso da onda R4 (<c>vasilhame.movimentado</c> v2,
    /// <c>RecursoNuvem.ComodatoR4</c>). Com o caixa livre (a devolução avulsa, PDV 10.12: o cliente devolve os vazios sem
    /// comprar), o F11 › V a oferece e o operador busca o cliente no próprio diálogo.
    /// </summary>
    public async Task<bool> BaixaComodatoHabilitadaAsync(CancellationToken ct = default) =>
        await ChaveComodatoAsync(ct)
        && await repositorioCaixa.RecursoDisponivelAsync(Sync.Push.RecursoNuvem.ComodatoR4.Tipo, Sync.Push.RecursoNuvem.ComodatoR4.Versao, ct);

    private async Task<bool> ChaveComodatoAsync(CancellationToken ct) =>
        sessao.Identidade is { } identidade
        && await configuracoes.ObterBoolAsync(ChavesConfiguracao.VasilhameComodato, identidade.LojaId, ct);

    /// <summary><c>pdv.vasilhame_comodato_max_por_cliente</c> da loja (0 a 9.999; padrão 6).</summary>
    public async Task<int> MaximoComodatoAsync(CancellationToken ct = default) =>
        sessao.Identidade is { } identidade
            ? Math.Clamp(await configuracoes.ObterInteiroAsync(
                ChavesConfiguracao.VasilhameComodatoMaxPorCliente, identidade.LojaId, ChavesConfiguracao.VasilhameComodatoMaxPorClientePadrao, ct), 0, 9_999)
            : ChavesConfiguracao.VasilhameComodatoMaxPorClientePadrao;

    /// <summary>
    /// O comodato estimado do cliente da venda por casco (MD 4.5), sem a venda em andamento; vazio sem cliente.
    /// </summary>
    public async Task<IReadOnlyDictionary<Guid, int>> ComodatoClienteAsync(CancellationToken ct = default) =>
        Atual?.ClienteId is { } cliente ? await consultas.ComodatoEstimadoAsync(cliente, ct) : new Dictionary<Guid, int>();

    /// <summary>O comodato estimado de um cliente por casco (MD 4.5): o da devolução avulsa com o caixa livre (F3-B40).</summary>
    public Task<IReadOnlyDictionary<Guid, int>> ComodatoDoClienteAsync(Guid clienteId, CancellationToken ct = default) =>
        consultas.ComodatoEstimadoAsync(clienteId, ct);

    /// <summary>
    /// Cascos do item cheio com o empréstimo em comodato (PDV 10.12 [PDV-2]; F3-B40; D84): dos faltantes,
    /// <paramref name="emprestados"/> o cliente leva emprestados (cobrados = faltantes − emprestados). Exige o recurso e a
    /// chave (<see cref="ComodatoDisponivelAsync"/>) e o cliente cadastrado. O saldo do cliente depois do empréstimo (o
    /// estimado, MD 4.5, somando todos os cascos, mais os emprestados desta venda) até
    /// <c>pdv.vasilhame_comodato_max_por_cliente</c> passa com <c>pdv.vasilhame.comodato</c>; acima, ou sem ela, sem a
    /// <paramref name="liberacao"/>, nada muda e o resultado diz o que a tela pede ao supervisor (que precisa da mesma
    /// permissão). O saldo até o qual o supervisor já liberou na venda não pede de novo. Grava a auditoria
    /// <c>comodato_emprestado</c> (sobe com a onda R4) e, com a liberação, a <c>liberacao</c> e a linha <c>comodato</c>.
    /// Com <paramref name="emprestados"/> 0, é o <see cref="RegistrarCascosAsync(int, decimal, CancellationToken)"/> (o
    /// empréstimo anterior do item sai).
    /// </summary>
    public async Task<ResultadoComodato> RegistrarCascosAsync(
        int sequenciaCheio, decimal trazidos, int emprestados, LiberacaoConcedida? liberacao = null, CancellationToken ct = default)
    {
        if (emprestados <= 0)
        {
            return new ResultadoComodato(await RegistrarCascosAsync(sequenciaCheio, trazidos, ct), null);
        }

        var venda = Atual ?? throw new RegraNegocioException("Não há venda em andamento.");
        if (venda.ClienteId is not { } clienteId)
        {
            throw new RegraNegocioException(Venda.MensagemComodatoSemCliente);
        }

        if (!await ComodatoDisponivelAsync(ct))
        {
            throw new RegraNegocioException(MensagemComodatoIndisponivel);
        }

        if (liberacao is not null && !liberacao.Supervisor.Tem(PermissoesPdv.VasilhameComodato))
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão para emprestar cascos (comodato).");
        }

        var cheio = venda.ObterItem(sequenciaCheio);
        var produto = venda.ProdutosRegistrados.FirstOrDefault(p => p.Id == cheio.ProdutoId);
        var cascoId = produto?.VasilhameProdutoId ?? throw new RegraNegocioException($"O item {sequenciaCheio} não é de produto retornável.");
        var casco = await catalogo.ObterAsync(cascoId, ct)
                    ?? throw new RegraNegocioException("Casco (vasilhame) do produto não está no catálogo local — procure o gerente.");
        var estimado = (await consultas.ComodatoEstimadoAsync(clienteId, ct)).Values.Sum();
        var desteItem = venda.CascosEmprestados.Where(c => c.ItemVendaId == cheio.Id).Sum(c => c.Quantidade);
        var saldoDepois = estimado + venda.TotalEmprestados - desteItem + emprestados;
        var maximo = await MaximoComodatoAsync(ct);
        var cobertoPeloSupervisor = venda.ComodatoLiberadoAte is { } ate && saldoDepois <= ate;
        var permissao = Operador.Tem(PermissoesPdv.VasilhameComodato);
        if (liberacao is null && !cobertoPeloSupervisor && (!permissao || saldoDepois > maximo))
        {
            return new ResultadoComodato(null, permissao
                ? $"Emprestar {emprestados} casco(s): o cliente fica com {saldoDepois} em comodato (sem supervisor: até {maximo})"
                : $"Emprestar {emprestados} casco(s) ao cliente (sem permissão de comodato; ele fica com {saldoDepois})");
        }

        var core = liberacao is null
            ? null
            : new Liberacao(liberacao.Supervisor.Id, liberacao.Supervisor.LimiteDescontoPct, liberacao.Motivo, liberacao.ConcedidaEm,
                liberacao.Supervisor.Master);
        var agora = relogio.Agora;
        var item = await ExecutarAsync(
            v => v.RegistrarCascosTrazidos(sequenciaCheio, trazidos, casco, agora, emprestados, core, core is null ? null : saldoDepois),
            (v, _) =>
            {
                var texto = $"Item {sequenciaCheio}: {emprestados} casco(s) {casco.Descricao} emprestado(s) ao cliente na venda {v.NumeroExibicao} " +
                            $"(saldo estimado depois: {saldoDepois}; limite {maximo})";
                var depois = new JsonObject
                {
                    ["produto_vasilhame_id"] = casco.Id.ToString(),
                    ["emprestados"] = emprestados,
                    ["pessoa_id"] = clienteId.ToString(),
                    ["saldo_depois"] = saldoDepois,
                }.ToJsonString();
                var emprestado = new RegistroAuditoria(AcaoAuditoriaComodato, Operador.Id, "item_venda", cheio.Id,
                    texto + (liberacao is null ? string.Empty : $" liberado por {liberacao.Supervisor.Nome}"),
                    liberacao?.Supervisor.Id, LocalizacaoComodato, liberacao?.Motivo, Depois: depois);
                return liberacao is null
                    ? [emprestado]
                    : [emprestado, new RegistroAuditoria("liberacao", Operador.Id, "vendas", v.Id, $"{texto} liberado pelo supervisor",
                        liberacao.Supervisor.Id, LocalizacaoComodato, liberacao.Motivo, Depois: depois)];
            },
            ct);
        return new ResultadoComodato(item, null);
    }

    /// <summary>A baixa com o caixa livre sem o cliente escolhido no diálogo (F3-B40).</summary>
    public const string MensagemBaixaSemCliente =
        "Busque o cliente que devolve os cascos (nome, CPF/CNPJ ou código) para dar baixa no comodato dele.";

    /// <summary>A ação de auditoria do empréstimo (<c>ACOES_AUDITORIA_FASE3</c>; sobe com a onda R4).</summary>
    public const string AcaoAuditoriaComodato = "comodato_emprestado";

    /// <summary>A <c>localizacao</c> das auditorias do comodato (F3-B40).</summary>
    public const string LocalizacaoComodato = "PDV › Comodato";

    public const string MensagemComodatoIndisponivel =
        "Empréstimo de cascos (comodato) indisponível neste caixa agora: responda os cascos sem emprestar (eles são cobrados).";

    /// <summary>
    /// Confere o comodato da venda de novo no F10 e na conclusão (F3-B40): com cascos emprestados, a chave, o recurso da
    /// nuvem (a <paramref name="versao"/> do <c>venda.finalizada</c> que vai ser gravada, na conclusão) e o limite por
    /// cliente (o saldo estimado agora mais os emprestados da venda, contra o limite ou o que o supervisor liberou).
    /// Recusa com a orientação: os cascos do item se respondem de novo (cobrados, ou com a liberação). Sem emprestados,
    /// nada.
    /// </summary>
    private async Task ConferirComodatoAsync(int? versao, CancellationToken ct)
    {
        if (Atual is not { TotalEmprestados: > 0 } venda)
        {
            return;
        }

        if (!await ComodatoDisponivelAsync(ct) || versao is < FabricaEventos.VersaoVendaFinalizadaComodato)
        {
            throw new RegraNegocioException(
                $"{venda.TotalEmprestados} casco(s) emprestado(s), mas o comodato não está mais disponível neste caixa: volte aos itens (Esc) " +
                "e responda os cascos de novo (F3 no item) para cobrá-los.");
        }

        var saldo = (await consultas.ComodatoEstimadoAsync(venda.ClienteId!.Value, ct)).Values.Sum() + venda.TotalEmprestados;
        var maximo = await MaximoComodatoAsync(ct);
        if (saldo > maximo && !(venda.ComodatoLiberadoAte is { } ate && saldo <= ate))
        {
            throw new RegraNegocioException(
                $"O cliente ficaria com {saldo} casco(s) em comodato (limite {maximo}{(venda.ComodatoLiberadoAte is { } l ? $", liberado até {l}" : string.Empty)}): " +
                "volte aos itens (Esc) e responda os cascos de novo (F3 no item), com a liberação do supervisor ou cobrando os cascos.");
        }
    }

    /// <summary>
    /// O termo de empréstimo de vasilhame (PDV 10.12, 19.3; F3-B40), em 2 vias (a do cliente e a da loja, com a assinatura),
    /// pela fila de impressão (<c>vasilhame_termo</c>): documento não fiscal, depois do cupom da venda finalizada.
    /// </summary>
    private async Task ImprimirTermoComodatoAsync(Venda venda, List<string> avisos, CancellationToken ct)
    {
        try
        {
            var cliente = venda.ClienteId is { } id ? await consultas.ClienteAsync(id, ct) : null;
            var loja = sessao.Identidade is { } identidade ? await consultas.DadosLojaAsync(identidade.LojaId, ct) : null;
            var linhas = venda.CascosEmprestados
                .GroupBy(c => c.ProdutoVasilhameId)
                .Select(g => new LinhaTermoComodato(venda.DescricaoCasco(g.Key), g.Sum(c => c.Quantidade), g.First().ValorReferencia))
                .ToList();
            var termo = new TermoComodato(
                loja?.NomeLoja ?? sessao.NomeLoja,
                loja?.RazaoSocial,
                venda.NumeroExibicao,
                venda.FinalizadaEm ?? relogio.Agora,
                cliente?.Nome ?? venda.NomeNota ?? "Cliente",
                cliente?.CpfCnpj ?? venda.CpfCnpjNota,
                cliente is { CadastroLocal: false } ? cliente.Codigo : null,
                Operador.Nome,
                linhas);
            var conteudo = LayoutsCaixa.TermoComodato(termo, Fuso, impressao.Colunas);
            if (await impressao.ImprimirAsync("vasilhame_termo", venda.Id, conteudo,
                    e => $"Termo de empréstimo dos cascos não impresso ({e}) — ficou na fila para reimpressão (F7).", LayoutsCaixa.ViasTermoComodato, ct)
                is { } aviso)
            {
                avisos.Add(aviso);
            }
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogError(e, "Falha ao gerar o termo de empréstimo da venda {Numero}", venda.NumeroExibicao);
            avisos.Add("Termo de empréstimo dos cascos não gerado — chame o gerente.");
        }
    }

    /// <summary>
    /// Baixa do comodato (F11 › V; PDV 10.12 [PDV-2]; F3-B40): os cascos que o cliente devolve do que levou emprestado, até
    /// o saldo estimado dele no casco; o excedente entra como devolução comum. O cliente é o da venda em andamento ou, com
    /// o caixa livre (a devolução avulsa: o cliente devolve os vazios sem comprar), o <paramref name="clienteId"/> escolhido
    /// no diálogo. Com a venda, só o cliente dela. Exige <see cref="BaixaComodatoHabilitadaAsync"/>.
    /// </summary>
    public async Task<ResultadoBaixaComodato> BaixarComodatoAsync(
        Guid produtoVasilhameId, decimal quantidade, Guid? clienteId = null, CancellationToken ct = default)
    {
        Guid cliente;
        if (Atual is { } venda)
        {
            cliente = venda.ClienteId ?? throw new RegraNegocioException("Para dar baixa no comodato, identifique o cliente cadastrado (F5).");
            if (clienteId is { } outro && outro != cliente)
            {
                throw new RegraNegocioException("Com a venda em andamento, a baixa do comodato é só do cliente da venda.");
            }
        }
        else
        {
            cliente = clienteId ?? throw new RegraNegocioException(MensagemBaixaSemCliente);
        }

        if (caixa is null || !await BaixaComodatoHabilitadaAsync(ct))
        {
            throw new RegraNegocioException("Baixa do comodato indisponível neste caixa agora: use \"Só a entrada\" (F3).");
        }

        var saldo = (await consultas.ComodatoEstimadoAsync(cliente, ct)).GetValueOrDefault(produtoVasilhameId);
        var movimentos = await caixa.BaixarComodatoAsync(
            produtoVasilhameId, quantidade, cliente, saldo, await pessoasLocais.EhLocalAsync(cliente, ct), ct);
        var baixados = movimentos.Where(m => m.Destino == "baixa_comodato").Sum(m => m.Quantidade);
        return new ResultadoBaixaComodato(baixados, movimentos.Sum(m => m.Quantidade) - baixados);
    }

    /// <param name="complementos">As opções do diálogo dos complementos (F3-B15); nulo = sem complementos, como antes.</param>
    /// <param name="precoDigitado">O do diálogo do preço (PDV 10.4; F3-B16), com a auditoria <c>preco_alterado</c>.</param>
    /// <param name="lote">
    /// O lote da lista (com o <paramref name="loteDaLista"/>, para o aviso do saldo) ou o digitado fora dela (PDV 10.8;
    /// F3-B20). O vencido exige a <paramref name="autorizacaoVencido"/> e grava a auditoria <c>lote_vencido_liberado</c>.
    /// </param>
    public async Task<ItemVenda> IncluirAsync(
        ProdutoResolvido produto,
        decimal quantidade,
        string? codigoLido,
        string? origemEntrada = null,
        CancellationToken ct = default,
        IReadOnlyCollection<Guid>? complementos = null,
        PrecoDigitado? precoDigitado = null,
        LoteItem? lote = null,
        LoteCaixa? loteDaLista = null,
        AutorizacaoVencido? autorizacaoVencido = null,
        EtiquetaLida? etiqueta = null,
        AutorizacaoPeso? pesoDigitado = null,
        DadosItemOrcamento? orcamento = null)
    {
        ArgumentNullException.ThrowIfNull(produto);
        var agora = relogio.Agora;
        LimparAvisoLote();
        // F3-B74: o item do orçamento importado (o que entra direto, ou o do diálogo aberto pela importação).
        var doOrcamento = etiqueta is null ? orcamento ?? ItemOrcamentoDaInclusao(produto.Produto, produto.Fator * quantidade) : null;
        // O peso sem PIN (10.10, regra 6) só vale para quem tem pdv.venda.peso_manual; o supervisor vem pela liberação.
        if (pesoDigitado is { Liberacao: null } && !DigitaPeso)
        {
            throw new RegraNegocioException("Peso digitado: a inclusão precisa da liberação de quem tem a permissão de digitar o peso.");
        }

        if (etiqueta is not null && (pesoDigitado is not null || precoDigitado is not null || complementos is not null))
        {
            throw new RegraNegocioException(LeitorEtiqueta.MensagemComMultiplicador);
        }

        // O preço do produto sem preço (10.1) é do operador com pdv.venda.alterar_preco: conferido aqui, no logado agora.
        var liberaSemPreco = precoDigitado is not null && LiberaSemPreco;
        // O motivo sem PIN (regra 10) só vale para quem tem pdv.venda.vender_vencido; o supervisor vem pela liberação.
        if (autorizacaoVencido is { Liberacao: null } && !VendeVencido)
        {
            throw new RegraNegocioException("Lote vencido: a venda precisa da liberação de quem tem a permissão de vender vencido.");
        }

        ItemVenda Adicionar(Venda v) => etiqueta is not null
            ? v.AdicionarEtiqueta(produto, etiqueta, agora, lote, autorizacaoVencido)
            : v.AdicionarItem(
                produto, quantidade, codigoLido, agora, origemEntrada: origemEntrada, complementos: complementos, precoDigitado: precoDigitado,
                liberaSemPreco: liberaSemPreco, lote: lote, autorizacaoVencido: autorizacaoVencido, pesoDigitado: pesoDigitado,
                orcamento: doOrcamento);

        await AbrirVendaSeNecessarioAsync(v => Afetados(v, Adicionar(v)), ct);
        var vencido = lote?.Validade is { } validade && RegrasLote.Vencido(validade, RegrasLote.Hoje(agora, Fuso));
        Func<Venda, ItemVenda, IReadOnlyList<RegistroAuditoria>>? auditoria = precoDigitado is null && !vencido && pesoDigitado is null
            ? null
            : (_, item) =>
            [
                .. precoDigitado is null ? [] : new[] { AuditoriaPrecoDigitado(item, produto.Produto) },
                .. vencido ? new[] { AuditoriaLoteVencido(item, lote!, autorizacaoVencido!) } : [],
                .. pesoDigitado is null ? [] : new[] { AuditoriaPesoDigitado(item, item.Quantidade, null, pesoDigitado) },
            ];
        var incluido = await ExecutarAsync(Adicionar, auditoria, ct, (v, item) => Afetados(v, item));
        await AvisarLoteAsync(incluido, produto.Produto, loteDaLista, ct);
        if (etiqueta is not null && !produto.Produto.Fracionavel)
        {
            await AvisarUnidadeNaoFracionavelAsync(produto.Produto, etiqueta, ct);
        }

        return incluido;
    }

    /// <summary>
    /// <c>peso_digitado</c> (PDV 10.7; 10.10, regra 6; F3-B21): o produto, o peso (na inclusão) ou a quantidade de antes e a
    /// nova (no <c>F3</c> que aumenta) e quem liberou (nulo quando o operador tem <c>pdv.venda.peso_manual</c>), com o motivo
    /// da liberação. Sobe no lote de auditoria com o recurso da onda (<c>CatalogosNuvem.AcoesAuditoriaFase3</c>).
    /// </summary>
    private RegistroAuditoria AuditoriaPesoDigitado(ItemVenda item, decimal quantidade, decimal? antes, AutorizacaoPeso autorizacao) =>
        new("peso_digitado", Operador.Id, "itens_venda", item.Id,
            antes is { } a
                ? $"Peso digitado no item {item.Sequencia} ({item.Descricao}): de {NumeroBr.Quantidade(a)} para {NumeroBr.Quantidade(quantidade)} {item.Unidade}"
                : $"Peso digitado de {NumeroBr.Quantidade(quantidade)} {item.Unidade} no item {item.Sequencia} ({item.Descricao})",
            AutorizadoPorId: autorizacao.Liberacao?.SupervisorId,
            Localizacao: "PDV › Peso digitado",
            Motivo: autorizacao.Liberacao?.Motivo.Trim(),
            Antes: antes is { } anterior ? new JsonObject { ["quantidade"] = FormatoProtocolo.Quantidade(anterior) }.ToJsonString() : null,
            Depois: new JsonObject
            {
                ["produto_id"] = FormatoProtocolo.Uuid(item.ProdutoId),
                ["quantidade"] = FormatoProtocolo.Quantidade(quantidade),
                ["unidade"] = item.Unidade,
            }.ToJsonString());

    /// <summary>
    /// O <c>alerta.cadastro</c> <c>unidade_nao_fracionavel_balanca</c> (PDV 10.6; SYNC 9.24; F3-B21): o produto da etiqueta
    /// sem unidade fracionável entrou com KG no item e o ERP precisa corrigir o cadastro. Uma vez por produto enquanto o
    /// caixa está aberto (a nuvem mantém um alerta aberto por produto; o aviso repetido só junta a loja): a sessão de caixa
    /// nova (o caixa fechado e reaberto sem reiniciar o programa) avisa de novo, para o ERP reabrir o alerta que o gerente
    /// fechou sem corrigir o cadastro. Nunca impede a venda: a falha (o tipo não anunciado, o terminal em desativação) fica
    /// só no log.
    /// </summary>
    private async Task AvisarUnidadeNaoFracionavelAsync(ProdutoVenda produto, EtiquetaLida etiqueta, CancellationToken ct)
    {
        var sessaoCaixa = sessao.SessaoCaixa?.Id;
        if (sessaoCaixa != _alertasUnidadeSessao)
        {
            _alertasUnidade.Clear();
            _alertasUnidadeSessao = sessaoCaixa;
        }

        if (!_alertasUnidade.Add(produto.Id))
        {
            return;
        }

        try
        {
            var evento = FabricaEventos.AlertaCadastro(
                "unidade_nao_fracionavel_balanca", produto.Id, null,
                $"Produto {produto.Descricao} vendido por etiqueta de balança com a unidade {produto.Unidade}, que não é fracionável (o item entrou em KG)",
                new JsonObject { ["codigo_lido"] = etiqueta.Codigo, ["plu"] = etiqueta.Plu, ["unidade"] = produto.Unidade },
                IdGerador.Novo(), relogio.Agora, Operador.Id, sessaoCaixa);
            await repositorioCaixa.RegistrarEventoAvulsoAsync(evento, ct);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            _alertasUnidade.Remove(produto.Id);
            log.LogWarning(e, "Alerta de cadastro da etiqueta de balança não gravado (produto {ProdutoId}).", produto.Id);
        }
    }

    /// <summary>Os produtos cujo alerta de unidade não fracionável já foi para o outbox na sessão de caixa <see cref="_alertasUnidadeSessao"/>.</summary>
    private readonly HashSet<Guid> _alertasUnidade = [];

    /// <summary>A sessão de caixa dos avisos de <see cref="_alertasUnidade"/> (outra sessão começa a lista de novo).</summary>
    private Guid? _alertasUnidadeSessao;

    /// <summary>
    /// <c>lote_vencido_liberado</c> (PDV 10.8; 10.10, regra 10; F3-B20): o lote, a validade, o motivo e quem liberou (nulo
    /// quando o próprio operador tem a permissão). Sobe no lote de auditoria com o recurso da onda.
    /// </summary>
    private RegistroAuditoria AuditoriaLoteVencido(ItemVenda item, LoteItem lote, AutorizacaoVencido autorizacao) =>
        new("lote_vencido_liberado", Operador.Id, "itens_venda", item.Id,
            $"{lote.Texto} vendido vencido no item {item.Sequencia} ({item.Descricao})",
            AutorizadoPorId: autorizacao.Liberacao?.SupervisorId,
            Localizacao: "PDV › Lote",
            Motivo: (autorizacao.Liberacao?.Motivo ?? autorizacao.Motivo).Trim(),
            Depois: new JsonObject
            {
                ["lote_id"] = FormatoProtocolo.Uuid(lote.Id),
                ["lote"] = lote.Codigo,
                ["validade_lote"] = FormatoProtocolo.Data(lote.Validade),
                ["produto_id"] = FormatoProtocolo.Uuid(item.ProdutoId),
            }.ToJsonString());

    /// <summary>
    /// Os avisos do lote depois da inclusão (PDV 10.8, 27.3; F3-B20), que nunca bloqueiam: o lote digitado fora da lista
    /// ("Lote não cadastrado"), a soma das linhas do mesmo lote acima do saldo dele (regra 13) e, no produto sem "Solicita
    /// Lote PDV" com <c>pdv.aviso_vencimento</c> ligada e o recurso da onda, o vencimento do primeiro lote com saldo (regra 14).
    /// </summary>
    private async Task AvisarLoteAsync(ItemVenda item, ProdutoVenda produto, LoteCaixa? loteDaLista, CancellationToken ct)
    {
        if (item.Lote is { } lote)
        {
            if (!lote.Listado)
            {
                AvisoLote = $"{RegrasLote.MensagemNaoCadastrado}: {lote.Codigo}";
                return;
            }

            if (loteDaLista is not null && Atual is { } venda)
            {
                AvisarSaldo(venda, loteDaLista);
            }

            return;
        }

        if (produto.SolicitaLote || item.EhKit || sessao.Identidade is not { } identidade
            || !await configuracoes.ObterBoolAsync(ChavesConfiguracao.AvisoVencimento, identidade.LojaId, ChavesConfiguracao.AvisoVencimentoPadrao, ct)
            || !await RecursoDaOndaAsync(ct))
        {
            return;
        }

        var lista = await LotesDoProdutoAsync(produto.Id, ct);
        if (RegrasLote.AvisoVencimento(lista.Lotes, lista.Hoje, lista.DiasAviso) is { } aviso)
        {
            AvisoLote = $"{produto.Descricao}: {RegrasLote.TextoVencimento(aviso.Lote, lista.Hoje)}";
            AvisoLoteVencido = aviso.Situacao == SituacaoValidade.Vencido;
        }
    }

    /// <summary>
    /// Regra 13: a soma das linhas ativas do mesmo lote na venda contra o saldo dele; acima, o aviso "Saldo do lote L-B: 2".
    /// Coube: o aviso do saldo desse lote sai; outro aviso na faixa (não cadastrado, vencimento) fica.
    /// </summary>
    private void AvisarSaldo(Venda venda, LoteCaixa lote)
    {
        var naVenda = venda.ItensAtivos.Where(i => i.Lote?.Id == lote.Id).Sum(i => i.Quantidade);
        if (RegrasLote.AvisoSaldo(lote, naVenda) is { } aviso)
        {
            AvisoLote = aviso;
            AvisoLoteVencido = false;
            _avisoSaldoDoLote = lote.Id;
        }
        else if (_avisoSaldoDoLote == lote.Id)
        {
            LimparAvisoLote();
        }
    }

    /// <summary>
    /// O aviso do saldo de novo depois de a quantidade de uma linha com lote mudar (PDV 10.8; 10.10, regra 13; F3-B20): o
    /// F3 e a janela do item, o "+" e o "−" e o cancelamento do item (total ou parcial). A soma das linhas ativas do mesmo
    /// lote é conferida com o saldo de agora (<see cref="CatalogoLocal.LotesAsync"/>): passou, avisa; voltou a caber, o
    /// aviso do saldo desse lote sai (<see cref="AvisarSaldo"/>). Os outros avisos (não cadastrado, vencimento) ficam até
    /// a próxima inclusão (D127 (6)), e a linha sem lote ou com o lote não cadastrado não mexe no aviso. Nunca bloqueia.
    /// </summary>
    private async Task ReavaliarSaldoLoteAsync(ItemVenda? item, CancellationToken ct)
    {
        if (item?.Lote is not { Id: { } loteId } || Atual is not { Aberta: true } venda)
        {
            return;
        }

        // O lote que saiu da lista (inativado no ERP depois da inclusão) fica sem saldo conhecido: o aviso dele sai.
        var lote = (await formas.LotesAsync(item.ProdutoId, ct)).Lotes.FirstOrDefault(l => l.Id == loteId);
        if (lote is not null)
        {
            AvisarSaldo(venda, lote);
        }
        else if (_avisoSaldoDoLote == loteId)
        {
            LimparAvisoLote();
        }
    }

    private void LimparAvisoLote()
    {
        AvisoLote = null;
        AvisoLoteVencido = false;
        _avisoSaldoDoLote = null;
    }

    /// <summary>
    /// <c>preco_alterado</c> do preço digitado na inclusão (10.4): sobe no lote de auditoria com o recurso da onda
    /// (<c>CatalogosNuvem.AcoesAuditoriaFase3</c>), com a origem e o preço no <c>depois</c>.
    /// </summary>
    private RegistroAuditoria AuditoriaPrecoDigitado(ItemVenda item, ProdutoVenda produto)
    {
        // O de preço zero sem as marcas (10.1) fica identificado: foi o operador com pdv.venda.alterar_preco quem deu o preço.
        var (origem, rotulo) = produto.Generico ? ("generico", "produto genérico")
            : produto.SolicitaPreco ? ("solicita_preco", "solicita preço")
            : ("sem_preco", "produto sem preço no cadastro");
        return new("preco_alterado", Operador.Id, "itens_venda", item.Id,
            $"Preço digitado de R$ {NumeroBr.Preco(item.PrecoUnitario)} no item {item.Sequencia} ({rotulo})",
            Localizacao: "PDV › Preço digitado",
            Depois: new JsonObject
            {
                ["origem"] = origem,
                ["preco_unitario"] = FormatoProtocolo.Preco(item.PrecoUnitario),
                ["descricao"] = item.Descricao,
            }.ToJsonString());
    }

    /// <summary>
    /// Valida a inclusão numa venda descartável antes de reservar o número: item recusado — pela regra, pelo saldo com o
    /// bloqueio ligado ou pelo caixa — não gasta número.
    /// </summary>
    private async Task AbrirVendaSeNecessarioAsync(Func<Venda, IReadOnlyCollection<Guid>> validar, CancellationToken ct)
    {
        if (VendaAberta)
        {
            return;
        }

        // PDV 8.1, 8.3 (C11a): sem caixa aberto não há venda. O terminal sem o serviço de caixa (testes antigos do
        // Core/Data) segue sem sessão.
        if (caixa is not null && sessao.SessaoCaixa is null)
        {
            throw new RegraNegocioException(MensagemCaixaFechado);
        }

        // Decisão 89: com a conferência do fechamento já mostrada, a sessão só fecha (a venda mudaria o calculado dela).
        if (caixa is not null)
        {
            await caixa.GarantirSemConferenciaMostradaAsync(ct);
        }

        // T13: a venda nem começa se a nuvem não aceita o `venda.finalizada` (o gravador recusaria no commit).
        if (!await repositorioCaixa.TipoAceitoAsync("venda.finalizada", FabricaEventos.VersaoSchemaVenda, ct))
        {
            throw new RegraNegocioException(Data.Outbox.GravadorOutbox.MensagemTipoNaoAnunciado("venda.finalizada", FabricaEventos.VersaoSchemaVenda));
        }

        await GarantirTempoOfflineAsync(ct);

        // SYNC 8.6 (C15): com a lacuna a declarar, a venda nova espera o supervisor (a que está aberta termina).
        if (sincronizacao.Situacao is { Terminal: EstadoTerminalSync.Lacuna, Lacuna: { } lacuna })
        {
            throw new RegraNegocioException(MensagemLacuna(lacuna.Faixa));
        }

        // Só a venda nova: a que está aberta termina (SYNC 2.5, empresa suspensa: "bloqueia novas vendas após a atual").
        if (sincronizacao.Situacao.Terminal is EstadoTerminalSync.HardwareAlterado or EstadoTerminalSync.Regressao or EstadoTerminalSync.Bloqueado
            or EstadoTerminalSync.Suspenso)
        {
            throw new RegraNegocioException(MensagemTerminalBloqueado);
        }

        // PDV 8.1: sessão de dia operacional anterior com `pdv.bloqueia_sessao_dia_anterior` não aceita venda nova.
        if (caixa?.AvaliarSessao() is { Situacao: Core.Caixa.SituacaoSessao.Bloqueada } bloqueio)
        {
            throw new RegraNegocioException(bloqueio.Mensagem!);
        }

        var agora = relogio.Agora;
        var descartavel = Venda.Iniciar(Guid.Empty, 1, sessao.Contexto(), Operador.Id, agora);
        var produtos = validar(descartavel);
        await ConferirEstoqueAsync(descartavel, produtos, ct);
        // PDV 20.4 (C10b): com a gaveta no limite, nenhuma venda nova começa (a em andamento termina), salvo a liberação.
        if (caixa is not null)
        {
            await caixa.GarantirLimiteParaNovaVendaAsync(ct);
        }

        var vendedor = await VendedorDaVendaNovaAsync(ct);
        var numero = await repositorio.ReservarNumeroVendaAsync(ct);
        // O aviso do lote é da venda em andamento (F3-B20): a nova começa sem o da anterior.
        LimparAvisoLote();
        Atual = Venda.Iniciar(IdGerador.Novo(), numero, sessao.Contexto(), Operador.Id, agora, vendedor);
        _vendedorEscolhido = null;
        AmarrarLiberacoesEstoque(Atual.Id, produtos);
    }

    /// <summary>
    /// PDV 30.6: com <c>pdv.dias_max_offline</c> preenchida, o terminal sem sincronizar além do prazo não começa venda
    /// nova. O18 do dono: a chave é nula (sem limite) e isto nunca bloqueia. A demonstração não sincroniza.
    /// </summary>
    private async Task GarantirTempoOfflineAsync(CancellationToken ct)
    {
        if (!sessao.IdentidadeReal || sessao.Identidade is not { } identidade)
        {
            return;
        }

        var limite = await configuracoes.ObterInteiroOuNuloAsync(ChavesConfiguracao.DiasMaxOffline, identidade.LojaId, null, ct);
        if (limite is not > 0)
        {
            return;
        }

        var situacao = await consultas.SituacaoOfflineAsync(ct);
        var offline = TempoOffline.Calcular(situacao.MaiorHoraVista, relogio.Agora, situacao.UltimoPullSucesso, situacao.SegundosOfflineAcumulados);
        if (TempoOffline.Excedido(offline, limite))
        {
            throw new RegraNegocioException(TempoOffline.Mensagem(limite.Value));
        }
    }

    /// <summary>Produtos cujo saldo a linha muda: o item ou, no produzido, os insumos da ficha (SYNC 15.2).</summary>
    private static IReadOnlyCollection<Guid> Afetados(Venda v, ItemVenda item)
    {
        var componentes = v.ComponentesEstoque(item);
        return componentes.Count > 0 ? componentes.Select(c => c.ProdutoId).ToList() : [item.ProdutoId];
    }

    private static IReadOnlyCollection<Guid> Afetados(Venda v, IEnumerable<ItemVenda> itens) =>
        itens.SelectMany(i => Afetados(v, i)).Distinct().ToList();

    /// <summary>
    /// Saldo estimado na inclusão (PDV 29.1; SYNC 15.1–15.2): para cada produto que controla estoque (o combo e o
    /// produzido não têm saldo próprio), saldo do espelho − vendas deste caixa ainda não refletidas − a venda em
    /// andamento. Negativo: aviso âmbar (O15 do dono, o padrão) ou, com o bloqueio ligado (online, ou offline com a chave
    /// própria), a recusa que a tela converte no pedido de liberação. A demonstração não tem estoque.
    /// </summary>
    private async Task ConferirEstoqueAsync(Venda venda, IReadOnlyCollection<Guid> produtos, CancellationToken ct)
    {
        AvisoEstoque = null;
        if (!sessao.IdentidadeReal || sessao.Identidade is not { } identidade || produtos.Count == 0)
        {
            return;
        }

        var controlados = new List<ProdutoVenda>();
        foreach (var id in produtos)
        {
            var produto = venda.ProdutosRegistrados.FirstOrDefault(p => p.Id == id) ?? await catalogo.ObterAsync(id, ct);
            if (produto is not null && TemSaldoProprio(produto))
            {
                controlados.Add(produto);
            }
        }

        if (controlados.Count == 0)
        {
            return;
        }

        var loja = identidade.LojaId;
        var regras = new RegrasEstoque(
            await configuracoes.ObterBoolAsync(ChavesConfiguracao.BloqueiaVendaSemEstoque, loja, ct)
            || await configuracoes.ObterBoolAsync(ChavesConfiguracao.ValidaEstoque, loja, ct),
            await configuracoes.ObterBoolAsync(ChavesConfiguracao.BloqueioEstoqueOffline, loja, ct));
        var saldos = await consultas.SaldosEstimadosAsync(controlados.Select(p => p.Id).ToList(), ct);
        var baixas = new Dictionary<Guid, decimal>(venda.BaixasEstimadas());
        // As suspensas deste caixa (PDV 22.3; F3-B23) seguram a mercadoria no balcão: contam no estimado como a da tela.
        foreach (var (produto, quantidade) in await BaixasDasSuspensasAsync(venda.Id, ct))
        {
            baixas[produto] = baixas.GetValueOrDefault(produto) + quantidade;
        }
        foreach (var produto in controlados)
        {
            var avaliacao = RegrasEstoqueVenda.Avaliar(
                produto.Descricao, saldos.GetValueOrDefault(produto.Id), baixas.GetValueOrDefault(produto.Id), regras, sincronizacao.Situacao.Online);
            if (avaliacao.Situacao == SituacaoEstoque.Bloqueio && !SemEstoqueLiberado(produto.Id, venda))
            {
                throw new EstoqueInsuficienteException(avaliacao.Mensagem!, produto.Id);
            }

            if (avaliacao.Situacao != SituacaoEstoque.Normal)
            {
                AvisoEstoque ??= avaliacao.Situacao == SituacaoEstoque.Bloqueio
                    ? $"{produto.Descricao}: vendido sem estoque com a liberação do supervisor."
                    : avaliacao.Mensagem;
            }
        }
    }

    /// <summary>
    /// Liberação do supervisor para vender o produto sem estoque (29.1, <c>pdv.venda.vender_sem_estoque</c>): vale para a
    /// venda em andamento (ou a que o item vai abrir, no mesmo login) e fica na auditoria <c>liberacao</c>, que sobe no
    /// lote. A auditoria é gravada antes: se ela falha (a trava D22 na desativação, erro do SQLite), nada fica liberado.
    /// </summary>
    public async Task LiberarSemEstoqueAsync(Guid produtoId, LiberacaoConcedida liberacao, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(liberacao);
        if (!liberacao.Supervisor.Tem(PermissoesPdv.VenderSemEstoque))
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão para liberar a venda sem estoque.");
        }

        var descricao = (await catalogo.ObterAsync(produtoId, ct))?.Descricao ?? "produto";
        await terminal.RegistrarAuditoriaAsync("liberacao", Operador.Id, "produtos", produtoId,
            $"Venda sem estoque de {descricao} liberada por {liberacao.Supervisor.Nome}", "PDV › Venda", liberacao.Supervisor.Id, ct,
            liberacao.Motivo);
        _semEstoqueLiberados.Add(new LiberacaoEstoque(produtoId, Operador, VendaAberta ? Atual!.Id : null));
    }

    /// <summary>
    /// F4 Remover item e o "Remover" da janela do item (PDV 13.1): pede o supervisor quando o operador não tem
    /// <c>pdv.venda.cancelar_item</c> ou quando <c>pdv.cancelar_item_exige_supervisor</c> (nuvem, padrão desligada) está ligada.
    /// </summary>
    public async Task<bool> CancelarItemExigeLiberacaoAsync(CancellationToken ct = default) =>
        !Operador.Tem(PermissoesPdv.CancelarItem)
        || (sessao.Identidade is { } identidade
            && await configuracoes.ObterBoolAsync(ChavesConfiguracao.CancelarItemExigeSupervisor, identidade.LojaId, ct));

    /// <summary>
    /// F3, a janela do item e o "−" (PDV 13.1, decisão 65): diminuir a quantidade tira unidades da venda, então é um
    /// cancelamento parcial. Quem pode cancelar item sozinho (<see cref="CancelarItemExigeLiberacaoAsync"/>) diminui como
    /// sempre; sem a permissão, a redução é recusada com <see cref="ReducaoExigeLiberacaoException"/> e a tela pede o
    /// supervisor e faz o cancelamento parcial liberado (<see cref="CancelarItemAsync"/>: linha cancelada, <c>autorizado_por_id</c>
    /// e auditorias <c>item_cancelado</c> e <c>liberacao</c>). Aumentar não muda.
    /// </summary>
    /// <param name="pesoDigitado">
    /// A liberação do peso digitado (F3-B21): o aumento da linha pesável (10.10, regra 6) sem <c>pdv.venda.peso_manual</c>
    /// é recusado com <see cref="PesoExigeLiberacaoException"/>, e a tela volta com ela.
    /// </param>
    public async Task AlterarQuantidadeAsync(int sequencia, decimal quantidade, CancellationToken ct = default, AutorizacaoPeso? pesoDigitado = null)
    {
        // PDV 10.7 (F3-B21): aumentar a linha do produto pesável é peso digitado, com o recurso da onda: com a permissão
        // entra direto, sem ela o supervisor libera. Diminuir segue o cancelamento parcial (abaixo).
        if (Atual is { Aberta: true } emAndamento && emAndamento.ObterItem(sequencia) is { Cancelado: false } pesavel
            && quantidade > pesavel.Quantidade && emAndamento.Pesavel(pesavel) && Venda.QuantidadeAceita(pesavel, quantidade)
            && await RecursoDaOndaAsync(ct))
        {
            if (pesoDigitado is null && !DigitaPeso)
            {
                throw new PesoExigeLiberacaoException(pesavel, quantidade);
            }

            pesoDigitado ??= new AutorizacaoPeso();
            var antes = pesavel.Quantidade;
            var aumentado = await ExecutarAsync(
                v =>
                {
                    v.AlterarQuantidade(sequencia, quantidade, Limite, pesoDigitado);
                    return v.ObterItem(sequencia);
                },
                (_, item) => [AuditoriaPesoDigitado(item, quantidade, antes, pesoDigitado)],
                ct,
                (v, item) => Afetados(v, item));
            await ReavaliarSaldoLoteAsync(aumentado, ct);
            return;
        }

        if (pesoDigitado is not null)
        {
            throw new RegraNegocioException("O peso digitado vale só para aumentar a linha do produto pesável.");
        }

        // Toda redução que o Core aceitaria pede o supervisor, pela mesma regra de formato que ele aplica
        // (Venda.QuantidadeAceita; decisão 88): a fração do item pesado também. Combo, casco, decimal fora do fracionável,
        // mais de 3 casas e fora do fator da embalagem (só a de fator maior que 1) continuam com a recusa de sempre, antes
        // de qualquer PIN.
        if (Atual is { Aberta: true } venda && venda.ObterItem(sequencia) is { Cancelado: false, EhKit: false, EhCasco: false } item
            && quantidade < item.Quantidade
            && Venda.QuantidadeAceita(item, quantidade)
            && await CancelarItemExigeLiberacaoAsync(ct))
        {
            throw new ReducaoExigeLiberacaoException(item, item.Quantidade - quantidade);
        }

        var alterado = await ExecutarAsync(
            v =>
            {
                v.AlterarQuantidade(sequencia, quantidade, Limite);
                return v.ObterItem(sequencia);
            },
            null,
            ct,
            (v, item) => Afetados(v, item));
        await ReavaliarSaldoLoteAsync(alterado, ct);
    }

    /// <summary>
    /// "−" sem poder cancelar item (<see cref="AlterarQuantidadeAsync"/>): a redução de 1 (ou de um fardo) do último item
    /// pede o supervisor. Nulo quando pode, ou quando o Core vai recusar o "−" de qualquer jeito (fracionado, abaixo de 1).
    /// </summary>
    private async Task<ReducaoExigeLiberacaoException?> ReducaoDoUltimoExigeLiberacaoAsync(CancellationToken ct)
    {
        if (Atual is not { Aberta: true } venda || venda.ItensAtivos.LastOrDefault(i => !i.EhCasco) is not { Fracionavel: false } ultimo)
        {
            return null;
        }

        var passo = ultimo.Embalagem?.Fator ?? 1m;
        return ultimo.Quantidade - passo >= passo && await CancelarItemExigeLiberacaoAsync(ct)
            ? new ReducaoExigeLiberacaoException(ultimo, passo)
            : null;
    }

    /// <summary>
    /// Cancela o item (F4, PDV 13.1). Sem a <paramref name="liberacao"/>, exige que o operador possa cancelar sozinho
    /// (<see cref="CancelarItemExigeLiberacaoAsync"/>; o serviço confere também, sem confiar só na tela); com ela, o
    /// supervisor precisa de <c>pdv.venda.cancelar_item</c>, vira o <c>autorizado_por_id</c> e o motivo da linha cancelada,
    /// e o mesmo commit grava a auditoria <c>liberacao</c> (31.3; o motivo sobe em <c>depois.motivo</c>).
    /// </summary>
    /// <returns>A linha com o restante, no cancelamento parcial (a tela pergunta os cascos de novo se for retornável).</returns>
    public async Task<ItemVenda?> CancelarItemAsync(int sequencia, decimal? quantidade, LiberacaoConcedida? liberacao = null, CancellationToken ct = default)
    {
        if (liberacao is null && await CancelarItemExigeLiberacaoAsync(ct))
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemSemPermissao);
        }

        if (liberacao is not null && !liberacao.Supervisor.Tem(PermissoesPdv.CancelarItem))
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão para cancelar item.");
        }

        Guid? itemId = null;
        var orcamentoAntes = Atual?.OrcamentoId;
        var restante = await ExecutarAsync(
            v =>
            {
                itemId = v.ObterItem(sequencia).Id;
                return v.CancelarItem(sequencia, Operador.Id, relogio.Agora, Limite, quantidade, liberacao?.Motivo, liberacao?.Supervisor.Id);
            },
            (v, _) =>
            {
                var texto = $"Item {sequencia} cancelado na venda {v.NumeroExibicao}";
                var cancelado = new RegistroAuditoria("item_cancelado", Operador.Id, "item_venda", itemId!.Value,
                    texto + (liberacao is null ? string.Empty : $" com liberação de {liberacao.Supervisor.Nome}"), liberacao?.Supervisor.Id);
                return liberacao is null
                    ? [cancelado]
                    : [cancelado, new RegistroAuditoria("liberacao", Operador.Id, "itens_venda", itemId.Value,
                        $"{texto} liberado pelo supervisor", liberacao.Supervisor.Id, "PDV › Venda", liberacao.Motivo)];
            },
            ct);
        // A linha cancelada (com o lote) tira a quantidade dela da soma do lote; o restante do parcial volta a somar.
        await ReavaliarSaldoLoteAsync(Atual?.ObterItem(sequencia), ct);
        // O último item saiu (F3-B74; PDV 24.1): a venda vazia deixou o orçamento, que volta a ficar livre para outro
        // caixa (o mesmo DELETE de melhor esforço do cancelamento; offline, vence sozinha em 2 h).
        if (orcamentoAntes is { } orcamento && Atual is { OrcamentoId: null })
        {
            await SoltarReservaOrcamentoAsync(orcamento);
        }

        return restante;
    }

    /// <param name="liberacao">
    /// Liberação do supervisor (PDV 12.3, 31.3; C10a): usada só acima do limite do operador, vira linha de <c>liberacoes</c>,
    /// a auditoria do desconto leva o <c>autorizado_por_id</c> e o mesmo commit grava a auditoria <c>liberacao</c>, que sobe
    /// no lote de auditoria (SYNC 9.7, 9.22: com o motivo em <c>depois.motivo</c>).
    /// </param>
    /// <remarks>
    /// Sem <c>pdv.venda.desconto_item</c> no perfil (PDV 12.2), o limite do operador vale 0%: todo desconto pede o
    /// supervisor (<see cref="SituacaoDesconto.ExigeLiberacao"/>), e o liberado fica com a liberação gravada.
    /// </remarks>
    public Task<ResultadoDesconto> DescontoItemAsync(int sequencia, Desconto desconto, Liberacao? liberacao = null, CancellationToken ct = default) =>
        ExecutarAsync(
            v => v.AplicarDescontoItem(sequencia, desconto, LimiteDoDesconto(PermissoesPdv.DescontoItem), liberacao),
            (v, r) =>
            {
                if (!r.Aplicado)
                {
                    return [];
                }

                var item = v.ObterItem(sequencia);
                var texto = $"Desconto de R$ {r.Valor:N2} ({r.PercentualPedido:N2}%) no item {sequencia}";
                var desc = new RegistroAuditoria("desconto_item", Operador.Id, "item_venda", item.Id,
                    texto + (r.PorLiberacao ? " liberado pelo supervisor" : string.Empty), r.PorLiberacao ? liberacao!.SupervisorId : null);
                return r.PorLiberacao
                    ? [desc, LiberacaoDesconto("itens_venda", item.Id, texto, "desconto_item", r.Valor, liberacao!)]
                    : [desc];
            },
            ct);

    /// <remarks>Sem <c>pdv.venda.desconto_total</c> no perfil, o limite do operador vale 0% (como no item).</remarks>
    public Task<ResultadoDesconto> DescontoTotalAsync(Desconto desconto, Liberacao? liberacao = null, CancellationToken ct = default) =>
        ExecutarAsync(
            v => v.AplicarDescontoTotal(desconto, LimiteDoDesconto(PermissoesPdv.DescontoTotal), liberacao),
            (v, r) =>
            {
                if (!r.Aplicado)
                {
                    return [];
                }

                var texto = $"Desconto no total de R$ {r.Valor:N2} ({r.PercentualPedido:N2}%)";
                var desc = new RegistroAuditoria("desconto_total", Operador.Id, "venda", v.Id,
                    texto + (r.PorLiberacao ? " liberado pelo supervisor" : string.Empty), r.PorLiberacao ? liberacao!.SupervisorId : null);
                return r.PorLiberacao
                    ? [desc, LiberacaoDesconto("vendas", v.Id, texto, "desconto_total", r.Valor, liberacao!)]
                    : [desc];
            },
            ct);

    /// <summary>
    /// Auditoria <c>liberacao</c> do desconto acima do limite (PDV 31.3), no formato da fixture da SYNC 9.22: entidade da
    /// nuvem, <c>PDV › Desconto</c>, o valor no <c>depois</c> (o motivo entra nele no lote) e o supervisor.
    /// </summary>
    private RegistroAuditoria LiberacaoDesconto(string entidade, Guid registroId, string texto, string chave, decimal valor, Liberacao liberacao) =>
        new("liberacao", Operador.Id, entidade, registroId, $"{texto} liberado pelo supervisor", liberacao.SupervisorId, "PDV › Desconto",
            liberacao.Motivo, Depois: new JsonObject { [chave] = FormatoProtocolo.Dinheiro(valor) }.ToJsonString());

    public Task RemoverDescontoItemAsync(int sequencia, CancellationToken ct = default) =>
        ExecutarAsync(
            v =>
            {
                v.RemoverDescontoItem(sequencia);
                return true;
            },
            (v, _) => [new RegistroAuditoria("desconto_item_removido", Operador.Id, "item_venda", v.ObterItem(sequencia).Id,
                $"Desconto do item {sequencia} removido")],
            ct);

    public Task RemoverDescontoTotalAsync(CancellationToken ct = default) => ExecutarAsync(v => v.RemoverDescontoTotal(), ct);

    /// <summary>
    /// <c>Ctrl+F6</c> (PDV 10.5; F3-B16): o preço do item passa a ser o digitado. Com <c>pdv.venda.alterar_preco</c>, a
    /// redução conta no limite de desconto do operador (12.3) e acima dele o supervisor libera; sem ela, toda alteração é
    /// do supervisor (limite 0% e a liberação obrigatória). Grava a auditoria <c>preco_alterado</c> (antes e depois) e, com
    /// a liberação, a <c>liberacao</c> e a linha de <c>liberacoes</c> da venda (<c>alterar_preco</c>).
    /// </summary>
    public Task<ResultadoDesconto> AlterarPrecoAsync(int sequencia, decimal preco, Liberacao? liberacao = null, CancellationToken ct = default)
    {
        var temPermissao = Operador.Tem(PermissoesPdv.AlterarPreco);
        decimal precoAntes = 0m;
        return ExecutarAsync(
            v =>
            {
                precoAntes = v.ObterItem(sequencia).PrecoUnitario;
                return v.AlterarPrecoItem(sequencia, preco, temPermissao ? Limite : 0m, liberacao, exigeLiberacao: !temPermissao);
            },
            (v, r) =>
            {
                if (!r.Aplicado)
                {
                    return [];
                }

                var item = v.ObterItem(sequencia);
                var texto = $"Preço do item {sequencia} alterado de R$ {NumeroBr.Preco(precoAntes)} para R$ {NumeroBr.Preco(item.PrecoUnitario)}";
                var alterado = new RegistroAuditoria("preco_alterado", Operador.Id, "itens_venda", item.Id,
                    texto + (r.PorLiberacao ? " liberado pelo supervisor" : string.Empty), r.PorLiberacao ? liberacao!.SupervisorId : null,
                    "PDV › Alterar preço", r.PorLiberacao ? liberacao!.Motivo : null,
                    Antes: new JsonObject { ["preco_unitario"] = FormatoProtocolo.Preco(precoAntes) }.ToJsonString(),
                    Depois: new JsonObject
                    {
                        ["preco_unitario"] = FormatoProtocolo.Preco(item.PrecoUnitario),
                        ["preco_tabela"] = FormatoProtocolo.Preco(item.PrecoTabela),
                    }.ToJsonString());
                return r.PorLiberacao
                    ? [alterado, new RegistroAuditoria("liberacao", Operador.Id, "itens_venda", item.Id, $"{texto} liberado pelo supervisor",
                        liberacao!.SupervisorId, "PDV › Alterar preço", liberacao.Motivo,
                        Depois: new JsonObject { ["preco_unitario"] = FormatoProtocolo.Preco(item.PrecoUnitario) }.ToJsonString())]
                    : [alterado];
            },
            ct);
    }

    /// <summary>
    /// <c>F8</c> Tipo de preço (PDV 11.2; F3-B17): troca o tipo da venda em andamento e recalcula as linhas (o Core,
    /// <see cref="Venda.AlterarTipoPreco"/>). O Atacado pede <c>pdv.venda.tipo_preco_atacado</c>; sem ela, a
    /// <paramref name="liberacao"/> do supervisor (que vira a linha <c>tipo_preco</c> de <c>liberacoes</c>). Grava a
    /// auditoria <c>tipo_preco_alterado</c> (o tipo e o total antes e depois) e, com a liberação, a <c>liberacao</c>, no
    /// mesmo commit da venda. A tela só chega aqui com o recurso da onda R3 (a ação de auditoria é nova; Padrões da Fase 3).
    /// </summary>
    public Task<ResultadoTipoPreco> AlterarTipoPrecoAsync(string tipo, Liberacao? liberacao = null, CancellationToken ct = default)
    {
        var temPermissao = Operador.Tem(PermissoesPdv.TipoPrecoAtacado);
        var tipoAntes = Atual?.TipoPreco;
        return ExecutarAsync(
            v => v.AlterarTipoPreco(tipo, temPermissao, liberacao),
            (v, r) =>
            {
                if (!r.Aplicado)
                {
                    return [];
                }

                var texto = $"Tipo de preço da venda {v.NumeroExibicao} de {TipoPrecoVenda.Rotulo(tipoAntes ?? TipoPrecoVenda.Varejo)} para "
                            + $"{TipoPrecoVenda.Rotulo(r.Tipo)} (total de R$ {NumeroBr.Dinheiro(r.TotalAntes)} para R$ {NumeroBr.Dinheiro(r.TotalDepois)})";
                var antes = new JsonObject
                {
                    ["tipo_preco"] = tipoAntes,
                    ["total"] = FormatoProtocolo.Dinheiro(r.TotalAntes),
                }.ToJsonString();
                var depois = new JsonObject
                {
                    ["tipo_preco"] = r.Tipo,
                    ["total"] = FormatoProtocolo.Dinheiro(r.TotalDepois),
                    ["itens_recalculados"] = r.LinhasAlteradas,
                }.ToJsonString();
                var alterado = new RegistroAuditoria("tipo_preco_alterado", Operador.Id, "vendas", v.Id,
                    texto + (r.PorLiberacao ? " liberado pelo supervisor" : string.Empty), r.PorLiberacao ? liberacao!.SupervisorId : null,
                    "PDV › Tipo de preço", r.PorLiberacao ? liberacao!.Motivo : null, Antes: antes, Depois: depois);
                return r.PorLiberacao
                    ? [alterado, new RegistroAuditoria("liberacao", Operador.Id, "vendas", v.Id, $"{texto} liberado pelo supervisor",
                        liberacao!.SupervisorId, "PDV › Tipo de preço", liberacao.Motivo,
                        Depois: new JsonObject { ["tipo_preco"] = r.Tipo }.ToJsonString())]
                    : [alterado];
            },
            ct);
    }

    /// <summary>
    /// <c>Alt+G</c> Gelada (PDV 11.4; F3-B18): liga ou desliga o gelado no item (o Core, <see cref="Venda.AlternarGelado"/>). A
    /// marca vai à tabela local <c>itens_venda_gelados</c> no mesmo commit da venda; não há ação de auditoria (o acréscimo
    /// fica no <c>preco_unitario</c> e no <c>preco_tabela</c>, como um preço do cadastro).
    /// </summary>
    public Task<ResultadoGelado> AlternarGeladoAsync(int sequencia, CancellationToken ct = default) =>
        ExecutarAsync(v => v.AlternarGelado(sequencia), ct);

    /// <summary>
    /// O preço parcelado confirmado na tela de pagamento (PDV 11.2; F3-B18; D74), antes de passar o cartão em mais de uma
    /// parcela: a venda vai a <c>tipo_preco = 'parcelado'</c> (o Core, <see cref="Venda.AplicarPrecoParcelado"/>), com a
    /// auditoria <c>tipo_preco_alterado</c> (o tipo e o total antes e depois, e as parcelas) no mesmo commit. Sem item com o
    /// preço parcelado, nada muda. A tela só chega aqui com o recurso da onda R3 (Padrões da Fase 3). <paramref name="valor"/>
    /// é o informado para o cartão em parcelas: o parcelado que não deixa valor para ele é recusado
    /// (<see cref="Venda.MotivoParceladoSemValor"/>).
    /// </summary>
    /// <param name="liberacaoLimite">
    /// O supervisor que liberou o total do parcelado acima de <c>pdv.limite_valor_venda</c> (F3-B24): o total depois do
    /// parcelado passa pela mesma conferência do <c>F10</c> antes de ir à maquininha
    /// (<see cref="LimiteValorExigeLiberacaoException"/> sem a permissão nem a liberação).
    /// </param>
    public async Task<ResultadoParcelado> AplicarPrecoParceladoAsync(
        int parcelas, decimal? valor = null, LiberacaoConcedida? liberacaoLimite = null, CancellationToken ct = default)
    {
        if (Atual is { } atual && atual.PreverPrecoParcelado() is { Aplica: true } previa)
        {
            await ConferirLimiteValorAsync(liberacaoLimite, previa.TotalDepois, ct);
        }

        var tipoAntes = Atual?.TipoPreco;
        return await ExecutarAsync(
            v => v.AplicarPrecoParcelado(valor),
            (v, r) => r.Aplica
                ? [AuditoriaParcelado(v, tipoAntes, r.TotalAntes, r.TotalDepois,
                    $"Preço parcelado na venda {v.NumeroExibicao} (cartão em {parcelas}×)", r.LinhasAlteradas, parcelas)]
                : [],
            ct);
    }

    /// <summary>
    /// Sai do preço parcelado confirmado sem o pagamento parcelado (a maquininha não aprovou, a liberação da forma foi negada,
    /// a tela de pagamento reaberta; PDV 11.2; F3-B18): os preços e o tipo voltam aos do <c>F8</c>, com a auditoria
    /// <c>tipo_preco_alterado</c>. Devolve se voltou; fora desse estado não grava nada.
    /// </summary>
    public Task<bool> VoltarDoPrecoParceladoAsync(CancellationToken ct = default)
    {
        if (Atual is not { ParceladoSemPagamentoParcelado: true })
        {
            return Task.FromResult(false);
        }

        var totalAntes = Atual.Total;
        return ExecutarAsync(
            v => v.VoltarDoPrecoParcelado(),
            (v, voltou) => voltou
                ? [AuditoriaParcelado(v, TipoPrecoVenda.Parcelado, totalAntes, v.Total, $"Preço parcelado desfeito na venda {v.NumeroExibicao}", null, null)]
                : [],
            ct);
    }

    /// <summary>A auditoria <c>tipo_preco_alterado</c> da entrada e da saída do preço parcelado (F3-B18), como a do F8.</summary>
    private RegistroAuditoria AuditoriaParcelado(
        Venda v, string? tipoAntes, decimal totalAntes, decimal totalDepois, string texto, int? linhas, int? parcelas)
    {
        var antes = new JsonObject { ["tipo_preco"] = tipoAntes, ["total"] = FormatoProtocolo.Dinheiro(totalAntes) }.ToJsonString();
        var depois = new JsonObject { ["tipo_preco"] = v.TipoPreco, ["total"] = FormatoProtocolo.Dinheiro(totalDepois) };
        if (linhas is { } n)
        {
            depois["itens_recalculados"] = n;
        }

        if (parcelas is { } p)
        {
            depois["parcelas"] = p;
        }

        return new RegistroAuditoria("tipo_preco_alterado", Operador.Id, "vendas", v.Id,
            $"{texto}: total de R$ {NumeroBr.Dinheiro(totalAntes)} para R$ {NumeroBr.Dinheiro(totalDepois)}", null,
            "PDV › Pagamento", null, Antes: antes, Depois: depois.ToJsonString());
    }

    /// <summary>
    /// F6 › 3 Acréscimo no total (PDV 12.2; F3-B16), com a auditoria <c>acrescimo_total</c>; sem <c>pdv.venda.acrescimo</c>,
    /// com a <paramref name="liberacao"/> do supervisor (e a auditoria <c>liberacao</c>). O acréscimo não tem limite de % do
    /// operador nem linha em <c>liberacoes</c> (a SYNC 9.7 não tem a ação): a liberação fica na auditoria. Devolve o valor.
    /// </summary>
    public Task<decimal> AcrescimoAsync(Desconto acrescimo, LiberacaoConcedida? liberacao = null, CancellationToken ct = default)
    {
        if (liberacao is null && !Operador.Tem(PermissoesPdv.Acrescimo))
        {
            throw new RegraNegocioException("Sem a permissão de acréscimo: o supervisor libera.");
        }

        return ExecutarAsync(
            v => v.AplicarAcrescimo(acrescimo),
            (v, valor) =>
            {
                var pct = acrescimo.Tipo == TipoDesconto.Percentual ? $" ({NumeroBr.Percentual(acrescimo.Valor)}%)" : string.Empty;
                var texto = $"Acréscimo no total de R$ {NumeroBr.Dinheiro(valor)}{pct}";
                var depois = new JsonObject { ["acrescimo_total"] = FormatoProtocolo.Dinheiro(valor) }.ToJsonString();
                var registro = new RegistroAuditoria("acrescimo_total", Operador.Id, "vendas", v.Id,
                    texto + (liberacao is null ? string.Empty : " liberado pelo supervisor"), liberacao?.Supervisor.Id, "PDV › Acréscimo",
                    liberacao?.Motivo, Depois: depois);
                return liberacao is null
                    ? [registro]
                    : [registro, new RegistroAuditoria("liberacao", Operador.Id, "vendas", v.Id, $"{texto} liberado pelo supervisor",
                        liberacao.Supervisor.Id, "PDV › Acréscimo", liberacao.Motivo, Depois: depois)];
            },
            ct);
    }

    /// <summary>
    /// F6 › 4 (sem permissão especial, 12.2): tira o acréscimo no total e, com <paramref name="removerDesconto"/>, também o
    /// desconto no total do operador, num commit só (uma falha volta ao gravado).
    /// </summary>
    public Task RemoverAcrescimoTotalAsync(bool removerDesconto = false, CancellationToken ct = default) =>
        ExecutarAsync(
            v =>
            {
                if (removerDesconto)
                {
                    v.RemoverDescontoTotal();
                }

                v.RemoverAcrescimoTotal();
            },
            ct);

    /// <summary>F10: abre o pagamento e relê as regras dele (16.1, 16.7).</summary>
    public Task IniciarPagamentoAsync(CancellationToken ct = default) => IniciarPagamentoAsync(null, ct);

    /// <summary>
    /// F10: abre o pagamento e relê as regras dele (16.1, 16.7). Antes, o limite de valor da venda (PDV 29.3; F3-B24;
    /// <see cref="ConferirLimiteValorAsync"/>): acima dele, sem a permissão, a <see cref="LimiteValorExigeLiberacaoException"/>,
    /// e a tela volta aqui com a <paramref name="liberacaoLimite"/> do supervisor.
    /// </summary>
    public async Task IniciarPagamentoAsync(LiberacaoConcedida? liberacaoLimite, CancellationToken ct = default)
    {
        await ExigirSessaoDaVendaAsync(ct);
        // Com a baixa interna oferecida na loja (F3-B52), o limite passa aos pagamentos que não sejam a baixa: a baixa não
        // tem limite de valor (a forma já pede o supervisor). A venda que já tem um pagamento comum (o Esc voltou aos itens
        // com ele) confere aqui de novo, como antes do bloco.
        if (await LimiteNoF10Async(ct))
        {
            await ConferirLimiteValorAsync(liberacaoLimite, ct: ct);
        }

        await ConferirComodatoAsync(null, ct);
        await CarregarRegrasPagamentoAsync(ct);
        await ExecutarAsync(v => v.IniciarPagamento(), ct);
    }

    /// <summary>
    /// "Limite de Valor de Vendas PDV" da loja (<c>pdv.limite_valor_venda</c>; PDV 29.3; D15 = F3-Q27 (A); F3-B24), só com o
    /// recurso da onda R3 (a liberação grava a auditoria <c>limite_valor_liberado</c>, Padrões da Fase 3); sem ele, sem
    /// limite, como o 0.13.0. Nulo ou zero = sem limite.
    /// </summary>
    public async Task<decimal?> LimiteValorVendaAsync(CancellationToken ct = default) =>
        sessao.Identidade is { } identidade
        && await RecursoDaOndaAsync(ct)
        && await configuracoes.ObterDinheiroAsync(ChavesConfiguracao.LimiteValorVenda, identidade.LojaId, null, ct) is > 0m and var limite
            ? limite
            : null;

    /// <summary>
    /// Confere a venda contra o limite de valor (PDV 29.3; F3-B24) com o <paramref name="total"/> (o da venda quando nulo; o
    /// do preço parcelado antes de aplicá-lo): igual ao limite passa; acima, o operador com
    /// <c>pdv.venda.exceder_limite_valor</c> segue (a auditoria <c>limite_valor_liberado</c> registra), e sem ela a
    /// <see cref="LimiteValorExigeLiberacaoException"/>, que a tela converte no pedido ao supervisor. Liberado, a venda guarda o
    /// total coberto (<see cref="Venda.LimiteValorLiberadoAte"/>): até ele, nada é pedido de novo; o aumento acima dele pede
    /// outra liberação. A liberação do supervisor vira a linha <c>limite_valor</c> da venda e a auditoria <c>liberacao</c>, no
    /// mesmo commit.
    /// </summary>
    public async Task ConferirLimiteValorAsync(LiberacaoConcedida? liberacao = null, decimal? total = null, CancellationToken ct = default)
    {
        var venda = Atual ?? throw new RegraNegocioException("Não há venda em andamento.");
        var limite = await LimiteValorVendaAsync(ct);
        if (limite is null || !venda.ExigeLiberacaoLimiteValor(limite, total))
        {
            return;
        }

        var valor = Math.Max(total ?? venda.Total, venda.Total);
        if (liberacao is null && !Operador.Tem(PermissoesPdv.ExcederLimiteValor))
        {
            throw new LimiteValorExigeLiberacaoException(valor, limite.Value);
        }

        if (liberacao is not null && !liberacao.Supervisor.Tem(PermissoesPdv.ExcederLimiteValor))
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão para liberar a venda acima do limite de valor.");
        }

        var core = liberacao is null
            ? null
            : new Liberacao(liberacao.Supervisor.Id, liberacao.Supervisor.LimiteDescontoPct, liberacao.Motivo, liberacao.ConcedidaEm,
                liberacao.Supervisor.Master);
        await ExecutarAsync(
            v =>
            {
                v.LiberarLimiteValor(valor, core);
                return true;
            },
            (v, _) =>
            {
                var texto = $"Venda {v.NumeroExibicao} de R$ {NumeroBr.Dinheiro(valor)} acima do limite de valor (R$ {NumeroBr.Dinheiro(limite.Value)})";
                var depois = new JsonObject
                {
                    ["total"] = FormatoProtocolo.Dinheiro(valor),
                    ["limite_valor_venda"] = FormatoProtocolo.Dinheiro(limite.Value),
                }.ToJsonString();
                var liberado = new RegistroAuditoria(Venda.AcaoAuditoriaLimiteValorLiberado, Operador.Id, "vendas", v.Id,
                    texto + (liberacao is null ? " concluída pelo operador com a permissão" : $" liberada por {liberacao.Supervisor.Nome}"),
                    liberacao?.Supervisor.Id, LocalizacaoLimiteValor, liberacao?.Motivo, Depois: depois);
                return liberacao is null
                    ? [liberado]
                    : [liberado, new RegistroAuditoria("liberacao", Operador.Id, "vendas", v.Id, $"{texto} liberada pelo supervisor",
                        liberacao.Supervisor.Id, LocalizacaoLimiteValor, liberacao.Motivo, Depois: depois)];
            },
            ct);
    }

    /// <summary>A <c>localizacao</c> das auditorias do limite de valor (F3-B24).</summary>
    public const string LocalizacaoLimiteValor = "PDV › Limite de valor";

    public async Task CarregarRegrasPagamentoAsync(CancellationToken ct = default) =>
        RegrasPagamento = sessao.Identidade is { } identidade
            ? new RegrasPagamento(await configuracoes.ObterBoolAsync(ChavesConfiguracao.PixManualExigeSupervisor, identidade.LojaId, ct))
            : RegrasPagamento.Padrao;

    /// <summary>
    /// Formas que o caixa oferece (16.1; C8b): as do espelho que valem na loja, ativas, de uso no PDV, na ordem, menos as
    /// que a 1C não lança (TEF, crediário, boleto, vale…, <see cref="FluxoPagamento.Indisponivel"/>).
    /// </summary>
    public async Task<IReadOnlyList<FormaPagamentoInfo>> FormasPagamentoAsync(CancellationToken ct = default)
    {
        // A forma vale (16.11; F3-B46) só com o venda.finalizada v3 anunciado (sem chave nova: a forma ativa e "usa no PDV");
        // a baixa interna (16.14; F3-B52) também, pelo mesmo recurso (a trava da forma é no ERP, F3-B51).
        var valeLiberado = await ValeDisponivelAsync(ct);
        var baixaLiberada = await BaixaInternaDisponivelAsync(ct);
        return (await formas.FormasPagamentoAsync(ct)).Select(f => ParaInfo(f) with { ValeLiberado = valeLiberado, BaixaInternaLiberada = baixaLiberada })
            .Where(f => f.Fluxo != FluxoPagamento.Indisponivel).ToList();
    }

    public static FormaPagamentoInfo ParaInfo(FormaPagamentoRegistro f)
    {
        ArgumentNullException.ThrowIfNull(f);
        return new FormaPagamentoInfo(
            f.Id, f.Descricao, f.MeioPagamentoFiscal, f.TipoForma, f.PermiteTroco, f.LancaQuitada, f.AbrirGaveta, f.TaxaPct, f.SempreZeradoPdv,
            f.Integracao, ExigeSupervisor: f.ExigeSupervisor || f.SenhaLiberacaoHash is not null, GeraQrPix: f.GeraQrcodePix,
            PermiteParcelar: f.PermiteParcelar, ParcelasMaximo: f.ParcelasMaximo, ExigePessoa: f.ExigePessoa,
            RestringeIdadeMinima: f.RestringeIdadeMinima);
    }

    /// <summary>
    /// Permissões que o supervisor precisa ter para liberar a forma (31.3); vazio se o operador lança sozinho. Forma com
    /// "exige supervisor" ou senha de liberação (C8b, 16.2): <c>pdv.pagamento.forma_com_senha</c>. PIX manual: sempre com
    /// <c>pdv.pix_manual_exige_supervisor</c> (O9b, padrão), ou quando o operador não tem
    /// <c>pdv.pagamento.confirmar_pix_manual</c>. As duas regras se somam (PDV 16.2, ERP 10.2): uma liberação só cobre
    /// as duas, e o supervisor precisa das duas permissões. Baixa interna (16.14; F3-B52): o operador sem
    /// <c>pdv.pagamento.consumo_interno</c> pede a liberação de quem a tem (soma com a forma com senha).
    /// </summary>
    public IReadOnlyList<string> PermissoesParaLancar(FormaPagamentoInfo forma)
    {
        ArgumentNullException.ThrowIfNull(forma);
        var lista = new List<string>(2);
        if (forma.Fluxo == FluxoPagamento.BaixaInterna && !Operador.Tem(PermissoesPdv.ConsumoInterno))
        {
            lista.Add(PermissoesPdv.ConsumoInterno);
        }

        if (forma.ExigeSupervisor)
        {
            lista.Add(PermissoesPdv.FormaComSenha);
        }

        if (forma.Fluxo == FluxoPagamento.PixManual && (RegrasPagamento.PixManualExigeSupervisor || !Operador.Tem(PermissoesPdv.ConfirmarPixManual)))
        {
            lista.Add(PermissoesPdv.ConfirmarPixManual);
        }

        return lista;
    }

    /// <summary>
    /// A permissão que o diálogo de liberação pede (a primeira de <see cref="PermissoesParaLancar"/>), ou nula se o
    /// operador lança sozinho; as demais são conferidas no lançamento.
    /// </summary>
    public string? PermissaoParaLancar(FormaPagamentoInfo forma) => PermissoesParaLancar(forma).FirstOrDefault();

    /// <summary>
    /// O troco que passa sem confirmação (<c>pdv.troco_maximo</c> da loja; PDV 16.4), padrão R$ 500,00; nulo = sem limite (a
    /// chave vazia no ERP).
    /// </summary>
    public async Task<decimal?> TrocoMaximoAsync(CancellationToken ct = default) =>
        sessao.Identidade is { } identidade
            ? await configuracoes.ObterDinheiroAsync(ChavesConfiguracao.TrocoMaximo, identidade.LojaId, Venda.TrocoMaximoPadrao, ct)
            : Venda.TrocoMaximoPadrao;

    /// <summary>
    /// QR estático do PIX (16.7): BR Code com a chave, o recebedor e a cidade da loja, o valor e o número da venda como
    /// <c>txid</c>, gerado offline. Só na forma com "Gera QR Code Pix" (ou integração PIX estático) e com a chave PIX na
    /// loja; sem isso, a confirmação é manual sem QR.
    /// </summary>
    public async Task<PixPreparado> PrepararPixAsync(
        FormaPagamentoInfo forma, decimal valor, OfertaFormaPagamento? oferta = null, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(forma);
        var venda = Atual ?? throw new RegraNegocioException("Não há venda em andamento.");
        // Com a oferta aceita (F3-B36), o QR já sai com o total da promoção.
        var aplicado = oferta?.Falta ?? venda.PreverPagamento(forma, valor).ValorAplicado;
        var txid = PixEstatico.Txid(venda.NumeroExibicao);
        var loja = sessao.Identidade is { } identidade ? await consultas.DadosLojaAsync(identidade.LojaId, ct) : null;
        var geraQr = forma.GeraQrPix || forma.Integracao == IntegracaoForma.PixEstatico;
        var qr = geraQr && loja?.ChavePix is { } chave
            ? PixEstatico.Gerar(chave, loja.PixNomeRecebedor ?? loja.RazaoSocial, loja.PixCidadeRecebedor ?? string.Empty, aplicado, txid)
            : null;
        return new PixPreparado(aplicado, qr, txid, loja?.ChavePix);
    }

    /// <summary>
    /// Lança um pagamento (16.1): dinheiro e "outros" direto; cartão com os dados do POS (16.5, O9c); PIX com a
    /// confirmação manual (16.7), que grava a cobrança e a auditoria <c>pix_confirmado_manual</c>. A liberação do
    /// supervisor, quando a forma pede (<see cref="PermissaoParaLancar"/>), vira o <c>autorizado_por_id</c>, a linha de
    /// <c>liberacoes</c> e a auditoria <c>liberacao</c> do mesmo commit. Com a <paramref name="oferta"/> aceita
    /// (<see cref="OfertaDaForma"/>), o desconto da forma entra no mesmo commit. Quitado o total, finaliza
    /// (<c>pagamento.finaliza_ao_quitar</c>, padrão ligado). São dois commits de propósito: o cartão já aprovado na maquininha
    /// fica gravado mesmo que a finalização falhe ou o caixa caia; a venda volta quitada (<see cref="Venda.Quitada"/>) e o
    /// F10 ou o Enter finalizam (README › decisão 120).
    /// </summary>
    public async Task<ResultadoFinalizacao?> LancarPagamentoAsync(
        FormaPagamentoInfo forma,
        decimal valor,
        DetalhePagamento? detalhe = null,
        ConfirmacaoPix? pix = null,
        LiberacaoConcedida? liberacao = null,
        OfertaFormaPagamento? oferta = null,
        ValePreparado? vale = null,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(forma);
        var exigidas = PermissoesParaLancar(forma);
        // O vale vencido (F3-Q17): sem pdv.troca.fora_prazo, a liberação do supervisor que a tem (a linha forma_pagamento).
        if (vale is not null && PermissaoDoVale(vale) is { } doVale)
        {
            exigidas = [.. exigidas, doVale];
        }

        if (exigidas.Count > 0 && liberacao is null)
        {
            throw new RegraNegocioException($"A forma {forma.Descricao} exige a liberação do supervisor.");
        }

        // Defesa em profundidade: o diálogo confere só a primeira permissão; quem liberou precisa de todas.
        if (liberacao is not null && exigidas.FirstOrDefault(p => !liberacao.Supervisor.Tem(p)) is { } faltando)
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão {faltando} para liberar {forma.Descricao}.");
        }

        // Com a baixa interna oferecida (F3-B52), o limite de valor sai do F10 para cada pagamento que não seja a baixa (não só
        // o primeiro: o item incluído depois do Esc com um pagamento lançado também passa por ele): a tela confere antes da
        // maquininha; aqui é a defesa, sem a liberação (a da tela já ficou na venda; idempotente pelo já liberado).
        if (await ConfereLimiteNoPagamentoAsync(forma, ct))
        {
            await ConferirLimiteValorAsync(ct: ct);
        }

        var supervisor = liberacao is null
            ? null
            : new Liberacao(liberacao.Supervisor.Id, liberacao.Supervisor.LimiteDescontoEfetivoPct, liberacao.Motivo, liberacao.ConcedidaEm,
                liberacao.Supervisor.Master);
        // O lançamento à vista depois do parcelado confirmado sem o pagamento parcelado volta os preços dentro do Core
        // (F3-B18): a saída do parcelado tem a auditoria tipo_preco_alterado no mesmo commit (PDV 11.2).
        var tipoAntes = Atual?.TipoPreco;
        var totalAntes = Atual?.Total ?? 0m;
        try
        {
            await ExecutarAsync(
                v => v.LancarPagamento(forma, valor, relogio.Agora, detalhe, pix, supervisor, oferta, vale?.Vale),
                (v, p) =>
                {
                    var auditoria = AuditoriaPagamento(forma, p, pix, liberacao);
                    if (tipoAntes == TipoPrecoVenda.Parcelado && v.TipoPreco != TipoPrecoVenda.Parcelado)
                    {
                        auditoria.Insert(0, AuditoriaParcelado(v, tipoAntes, totalAntes, v.Total,
                            $"Preço parcelado desfeito na venda {v.NumeroExibicao} (pagamento à vista)", null, null));
                    }

                    return auditoria;
                },
                ct);
        }
        catch when (vale?.Vale is { PagamentoVendaId: { } reservado } lido)
        {
            // A reserva feita para este pagamento não fica presa na nuvem até expirar (F3-B46).
            await LiberarReservaValeAsync(lido.Id, reservado, CancellationToken.None);
            throw;
        }

        await MarcarValeEmUsoAsync(vale?.Vale, ct);
        return Atual!.Falta == 0m ? await FinalizarAsync(ct) : null;
    }

    private List<RegistroAuditoria> AuditoriaPagamento(FormaPagamentoInfo forma, PagamentoVenda p, ConfirmacaoPix? pix, LiberacaoConcedida? liberacao)
    {
        var lista = new List<RegistroAuditoria>();
        var valor = $"R$ {NumeroBr.Dinheiro(p.Valor)}";
        if (pix is not null)
        {
            var fuso = Core.Comum.DiaOperacional.ObterFuso(sessao.FusoHorario);
            lista.Add(new RegistroAuditoria("pix_confirmado_manual", Operador.Id, "pagamentos_venda", p.Id,
                $"PIX de {valor} confirmado manualmente: {pix.PagadorNome} às {TimeZoneInfo.ConvertTime(pix.PagaEm, fuso):HH:mm}",
                liberacao?.Supervisor.Id, "PDV › Pagamento",
                Depois: new JsonObject
                {
                    ["pagador_nome"] = pix.PagadorNome,
                    ["paga_em"] = FormatoProtocolo.DataHora(pix.PagaEm),
                    ["valor"] = FormatoProtocolo.Dinheiro(p.Valor),
                    ["txid"] = pix.Txid,
                }.ToJsonString()));
        }

        if (liberacao is not null)
        {
            lista.Add(new RegistroAuditoria("liberacao", Operador.Id, "pagamentos_venda", p.Id,
                $"{forma.Descricao} de {valor} liberado por {liberacao.Supervisor.Nome}", liberacao.Supervisor.Id, "PDV › Pagamento", liberacao.Motivo,
                Depois: new JsonObject { ["forma_pagamento"] = forma.Descricao, ["valor"] = FormatoProtocolo.Dinheiro(p.Valor) }.ToJsonString()));
        }

        return lista;
    }

    /// <summary>
    /// Esc na tela de pagamento. O preço parcelado confirmado sem o pagamento parcelado (a liberação da forma recusada) volta
    /// aqui aos preços do <c>F8</c> (F3-B18), com a auditoria <c>tipo_preco_alterado</c>.
    /// </summary>
    public Task VoltarParaItensAsync(CancellationToken ct = default)
    {
        var tipoAntes = Atual?.TipoPreco;
        var totalAntes = Atual?.Total ?? 0m;
        return ExecutarAsync(
            v =>
            {
                v.VoltarParaItens();
                return true;
            },
            (v, _) => tipoAntes == TipoPrecoVenda.Parcelado && v.TipoPreco != TipoPrecoVenda.Parcelado
                ? [AuditoriaParcelado(v, tipoAntes, totalAntes, v.Total, $"Preço parcelado desfeito na venda {v.NumeroExibicao}", null, null)]
                : [],
            ct);
    }

    /// <summary>
    /// Del na tela de pagamento. Remover o pagamento parcelado volta os preços e o tipo do <c>F8</c> (PDV 11.2; F3-B18), com a
    /// auditoria <c>tipo_preco_alterado</c> no mesmo commit. Devolve o aviso ao operador, ou nulo: o pagamento com o crédito
    /// de uma troca cujo vale não saiu impresso (e que não é mais o crédito na memória: o papel saiu só com o saldo livre,
    /// ou não saiu) devolve o valor a um vale sem papel nem dígitos (<see cref="MensagemCreditoSemPapelRemovido"/>; revisão
    /// D63 do PR-26). O Del não é recusado: a venda suspensa precisa sair para o caixa fechar, e o vale sem papel se cancela
    /// e se emite outro.
    /// </summary>
    public async Task<string?> RemoverPagamentoAsync(int sequencia, CancellationToken ct = default)
    {
        var tipoAntes = Atual?.TipoPreco;
        var totalAntes = Atual?.Total ?? 0m;
        // O pagamento em vale removido libera a reserva online dele (F3-B46), depois do commit.
        var emVale = Atual?.PagamentosAtivos.FirstOrDefault(p => p.Sequencia == sequencia && p.ValeId is not null);
        await ExecutarAsync(
            v =>
            {
                v.RemoverPagamento(sequencia);
                return true;
            },
            (v, _) => tipoAntes == TipoPrecoVenda.Parcelado && v.TipoPreco != TipoPrecoVenda.Parcelado
                ? [AuditoriaParcelado(v, tipoAntes, totalAntes, v.Total, $"Preço parcelado desfeito na venda {v.NumeroExibicao} (pagamento removido)", null, null)]
                : [],
            ct);
        if (emVale is { ValeId: { } valeId })
        {
            await LiberarReservaValeAsync(valeId, emVale.Id, ct);
            if (CreditoTrocaPendente?.ValeId != valeId && await repositorioCaixa.CodigoValeTrocaSemPapelAsync(valeId, ct) is { } codigo)
            {
                log.LogWarning("Pagamento com o crédito da troca removido: o vale {Codigo} não saiu impresso", codigo);
                return MensagemCreditoSemPapelRemovido(codigo);
            }
        }

        return null;
    }

    /// <summary>Lança dinheiro na forma Dinheiro da loja (a primeira do tipo); quitado o total, finaliza.</summary>
    public async Task<ResultadoFinalizacao?> LancarDinheiroAsync(decimal valorRecebido, CancellationToken ct = default)
    {
        var dinheiro = (await FormasPagamentoAsync(ct)).FirstOrDefault(f => f.TipoForma == "dinheiro")
                       ?? throw new RegraNegocioException(MensagemSemFormaDinheiro);
        return await LancarPagamentoAsync(dinheiro, valorRecebido, ct: ct);
    }

    // ---------------------------------------------------------------- cliente (F5; PDV 14.1, 14.2; O8 do dono)

    /// <summary>
    /// CPF/CNPJ na nota (14.1): com ou sem máscara, com os dígitos verificadores conferidos. Se o documento é de uma
    /// pessoa ativa do espelho, a venda leva também o <c>cliente_id</c> (que aciona a relevância <c>compra</c>); senão
    /// só o documento, sem criar cadastro (o cadastro rápido é da 1D). Devolve o cliente vinculado.
    /// </summary>
    public async Task<ClienteLocal?> IdentificarDocumentoAsync(string documento, string? nome, CancellationToken ct = default)
    {
        var doc = CnpjValidador.Normalizar(documento);
        var valido = doc.Length switch
        {
            11 => doc.All(char.IsAsciiDigit) && CpfValidador.Validar(doc),
            14 => CnpjValidador.Validar(doc),
            _ => false,
        };
        if (!valido)
        {
            throw new RegraNegocioException(MensagemDocumentoInvalido);
        }

        var cliente = await consultas.ClientePorDocumentoAsync(doc, ct);
        var vinculado = cliente is { Ativa: true } ? cliente : null;
        await ExecutarAsync(v => v.IdentificarCliente(doc, nome, vinculado?.Id, relogio.Agora), ct);
        return vinculado;
    }

    /// <summary>F5 › Buscar cliente (14.2): o cliente ativo do espelho, com o documento dele na nota quando tem.</summary>
    public async Task EscolherClienteAsync(ClienteLocal cliente, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(cliente);
        if (!cliente.Ativa)
        {
            throw new RegraNegocioException(MensagemClienteInativo);
        }

        var doc = CnpjValidador.Normalizar(cliente.CpfCnpj);
        var documento = (doc.Length == 11 && CpfValidador.Validar(doc)) || (doc.Length == 14 && CnpjValidador.Validar(doc)) ? doc : null;
        await ExecutarAsync(v => v.IdentificarCliente(documento, null, cliente.Id, relogio.Agora), ct);
    }

    public Task RemoverClienteAsync(CancellationToken ct = default) => ExecutarAsync(v => v.RemoverCliente(relogio.Agora), ct);

    public Task<IReadOnlyList<ClienteLocal>> BuscarClientesAsync(string texto, CancellationToken ct = default) =>
        consultas.BuscarClientesAsync(texto, ct);

    // ---------------------------------------------------------------- cadastro rápido (F5 › Ins; PDV 14.3; F3-B38)

    /// <summary>A API desta loja ainda não aplica o <c>pessoa.criada_no_caixa</c> (T13): o caixa não cadastra.</summary>
    public const string MensagemCadastroIndisponivel =
        "Cadastro de cliente no caixa ainda não disponível nesta loja (a nuvem precisa ser atualizada): cadastre pelo ERP › Pessoas.";

    public const string MensagemCadastroSemPermissao = "Sem a permissão de cadastrar cliente no caixa: o supervisor libera.";

    public const string MensagemCidadeDesconhecida =
        "Cidade não encontrada nesta UF: confira o nome (como nos Correios) e a UF, ou deixe o endereço em branco.";

    /// <summary>
    /// O "Novo cliente" abre só quando a nuvem aplica o <c>pessoa.criada_no_caixa</c> v1 (SYNC 17.5; T13): o recurso
    /// anunciado no handshake, nunca o <c>TipoAceito</c> (que trata a v1 como aceita sem handshake e gravaria um evento
    /// que a API antiga recusaria). Sem handshake, ou contra a API antiga, fica fechado; no terminal de demonstração,
    /// aberto.
    /// </summary>
    public Task<bool> CadastroRapidoDisponivelAsync(CancellationToken ct = default) =>
        repositorioCaixa.RecursoDisponivelAsync(RepositorioPessoasLocais.TipoEvento, 1, ct);

    /// <summary>
    /// F5 › Ins Novo cliente (PDV 14.3; MD 4.4.9; SYNC 9.18): confere o recurso e a permissão
    /// (<c>pdv.cliente.cadastro_rapido</c>, ou a <paramref name="liberacao"/> do supervisor), os campos (com o documento
    /// obrigatório, D82 e D207) e o documento único entre <c>pessoas</c> e <c>pessoas_locais</c>. Documento que já existe:
    /// nada é gravado e volta o cliente achado (<see cref="CadastroClienteLocal.JaExistia"/>), para a tela oferecer usá-lo.
    /// Senão grava a linha local e o evento num commit e põe o cliente na venda aberta (com o documento na nota). Sem
    /// venda aberta, só cadastra: o F5 seguinte já o acha.
    /// </summary>
    public async Task<CadastroClienteLocal> CadastrarClienteAsync(
        DadosNovoCliente dados, LiberacaoConcedida? liberacao = null, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(dados);
        if (!await CadastroRapidoDisponivelAsync(ct))
        {
            throw new RegraNegocioException(MensagemCadastroIndisponivel);
        }

        if (liberacao is null && !Operador.Tem(PermissoesPdv.CadastroRapidoCliente))
        {
            throw new RegraNegocioException(MensagemCadastroSemPermissao);
        }

        if (liberacao is not null && !liberacao.Supervisor.Tem(PermissoesPdv.CadastroRapidoCliente))
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão de cadastrar cliente no caixa.");
        }

        var agora = relogio.Agora;
        var validado = CadastroRapidoCliente.Validar(dados, DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(agora, Fuso).DateTime));
        if (await consultas.ClientePorDocumentoAsync(validado.Documento, ct) is { } existente)
        {
            return new CadastroClienteLocal(existente, JaExistia: true);
        }

        string? endereco = null;
        if (validado.Endereco is { } e)
        {
            var municipio = await pessoasLocais.MunicipioAsync(e.Cidade, e.Uf, ct)
                            ?? throw new RegraNegocioException(MensagemCidadeDesconhecida);
            endereco = FabricaEventos.EnderecoPessoaLocal(e.Cep, e.Logradouro, e.Numero, e.Complemento, e.Bairro, municipio, e.Uf);
        }

        var pessoa = new PessoaLocalRegistro
        {
            Id = IdGerador.Novo(),
            Tipo = validado.Tipo,
            Nome = validado.Nome,
            CpfCnpj = validado.Documento,
            Ddd = validado.Ddd,
            Telefone = validado.Telefone,
            Email = validado.Email,
            Nascimento = validado.Nascimento,
            Endereco = endereco,
            CriadoEm = agora,
            // Quem cadastrou é o operador logado, também com a liberação (o supervisor vai na auditoria).
            CriadoPorId = Operador.Id,
        };
        var resultado = await pessoasLocais.CadastrarAsync(
            pessoa, FabricaEventos.PessoaCriadaNoCaixa(pessoa, IdGerador.Novo(), sessao.SessaoCaixaId), ct);
        if (resultado.JaExistia)
        {
            return resultado;
        }

        log.LogInformation("Cliente cadastrado no caixa: {Id}", pessoa.Id);
        if (liberacao is not null)
        {
            await terminal.RegistrarAuditoriaAsync("liberacao", Operador.Id, "pessoas", pessoa.Id,
                $"Cadastro rápido do cliente {pessoa.Nome} liberado por {liberacao.Supervisor.Nome}",
                "PDV › Novo cliente", liberacao.Supervisor.Id, ct, liberacao.Motivo);
        }

        if (VendaAberta)
        {
            await EscolherClienteAsync(resultado.Cliente, ct);
        }

        await sincronizacao.AcordarAsync(ct);
        return resultado;
    }

    // ---------------------------------------------------------------- vendedor (PDV 15; F3-B28)

    /// <summary>
    /// O vendedor escolhido no <c>F7</c> antes do primeiro item (ou pela "Força escolha"), para a venda que ainda vai começar,
    /// com o login de quem escolheu: outro operador que entra no caixa não herda a escolha. Nulo depois que a venda começa.
    /// </summary>
    private (Guid Id, Operador Login)? _vendedorEscolhido;

    /// <summary>Os nomes dos vendedores já vistos (a lista do F7 e o padrão), para o cabeçalho da tela sem ir ao banco.</summary>
    private readonly Dictionary<Guid, string> _nomesVendedores = [];

    /// <summary>"Vendedor" ou "Atendente" (<c>pdv.atendente_ao_inves_vendedor</c>), da última leitura das chaves.</summary>
    public string RotuloVendedor { get; private set; } = ConfiguracaoVendedor.Desligada.Rotulo;

    private Guid? VendedorEscolhido =>
        _vendedorEscolhido is { } e && ReferenceEquals(e.Login, sessao.Operador) ? e.Id : null;

    /// <summary>
    /// As chaves do vendedor da loja (PDV 15; F3-B28). Sem o recurso da onda R3, todas desligadas: o <c>F7</c> e os pedidos
    /// são telas novas da onda, e o PDV que ainda grava a v1 manda o vendedor nulo, como o 0.13.0.
    /// </summary>
    public async Task<ConfiguracaoVendedor> ConfiguracaoVendedorAsync(CancellationToken ct = default)
    {
        if (!await RecursoDaOndaAsync(ct))
        {
            RotuloVendedor = ConfiguracaoVendedor.Desligada.Rotulo;
            return ConfiguracaoVendedor.Desligada;
        }

        var loja = sessao.Identidade?.LojaId;
        async Task<bool> Ler(string chave) =>
            loja is { } id ? await configuracoes.ObterBoolAsync(chave, id, ct) : ChavesConfiguracao.PadroesBool[chave];
        var configuracao = new ConfiguracaoVendedor(
            await Ler(ChavesConfiguracao.ForcaEscolhaVendedor),
            await Ler(ChavesConfiguracao.SolicitaVendedorFinalizacao),
            await Ler(ChavesConfiguracao.AtendenteAoInvesVendedor));
        RotuloVendedor = configuracao.Rotulo;
        return configuracao;
    }

    /// <summary>Os vendedores da loja para o <c>F7</c> (ativos, "É Vendedor", a loja permitida), com a busca por código ou nome.</summary>
    public async Task<IReadOnlyList<VendedorLocal>> VendedoresAsync(string? busca = null, CancellationToken ct = default)
    {
        var todos = sessao.Identidade is { } identidade ? await consultas.VendedoresAsync(identidade.LojaId, ct) : [];
        foreach (var v in todos)
        {
            _nomesVendedores[v.Id] = v.Nome;
        }

        return RegrasVendedor.Filtrar(todos, busca);
    }

    /// <summary>O vendedor da venda (ou o escolhido para a próxima, sem venda aberta), para marcar na lista do <c>F7</c>.</summary>
    public Guid? VendedorAtual => VendaAberta ? Atual!.VendedorId : VendedorEscolhido;

    /// <summary>O nome do vendedor (para o cabeçalho), dos já vistos; nulo quando a tela ainda não o conhece.</summary>
    public string? NomeVendedor(Guid id) => _nomesVendedores.GetValueOrDefault(id);

    /// <summary>
    /// A inclusão do primeiro item espera a escolha do vendedor (PDV 15, "Força escolha"): sem venda aberta, com o recurso da
    /// onda e a chave ligada, e sem o vendedor já escolhido no <c>F7</c>.
    /// </summary>
    public async Task<bool> VendedorAntesDoPrimeiroItemAsync(CancellationToken ct = default) =>
        !VendaAberta && (await ConfiguracaoVendedorAsync(ct)).ExigeAntesDoPrimeiroItem(VendedorEscolhido);

    /// <summary>O <c>F10</c> pede o vendedor (PDV 15, "Solicita vendedor na finalização" ou "Força escolha"): a venda está sem ele.</summary>
    public async Task<bool> VendedorNaFinalizacaoAsync(CancellationToken ct = default) =>
        VendaAberta && (await ConfiguracaoVendedorAsync(ct)).PedeNaFinalizacao(Atual!.VendedorId);

    /// <summary>
    /// <c>F7</c> (PDV 15; F3-B28): com a venda aberta, define ou troca o vendedor dela (nulo tira, salvo com a "Força
    /// escolha"); sem venda, guarda para a próxima (a que o próximo item começa). Sem permissão especial.
    /// </summary>
    public async Task EscolherVendedorAsync(VendedorLocal? vendedor, CancellationToken ct = default)
    {
        var configuracao = await ConfiguracaoVendedorAsync(ct);
        if (vendedor is null && configuracao.Obrigatorio)
        {
            throw new RegraNegocioException($"O {configuracao.Rotulo.ToLowerInvariant()} é obrigatório nesta loja: escolha outro em vez de tirar.");
        }

        if (vendedor is not null)
        {
            _nomesVendedores[vendedor.Id] = vendedor.Nome;
        }

        if (VendaAberta)
        {
            await ExecutarAsync(v => v.DefinirVendedor(vendedor?.Id), ct);
            return;
        }

        _vendedorEscolhido = vendedor is null ? null : (vendedor.Id, Operador);
    }

    /// <summary>Esquece o vendedor escolhido para a próxima venda (<c>Ctrl+N</c> com o caixa livre, PDV 28.3).</summary>
    public void EsquecerVendedorEscolhido() => _vendedorEscolhido = null;

    /// <summary>
    /// O vendedor da venda que vai começar (PDV 15): sem o recurso da onda, nenhum (a v1 sobe como no 0.13.0); com a "Força
    /// escolha" e nada escolhido, <see cref="VendedorObrigatorioException"/> (o item não entra); senão o escolhido no
    /// <c>F7</c> ou, sem ele, o próprio operador quando é vendedor da loja.
    /// </summary>
    private async Task<Guid?> VendedorDaVendaNovaAsync(CancellationToken ct)
    {
        if (!await RecursoDaOndaAsync(ct))
        {
            return null;
        }

        var configuracao = await ConfiguracaoVendedorAsync(ct);
        if (configuracao.ExigeAntesDoPrimeiroItem(VendedorEscolhido))
        {
            throw new VendedorObrigatorioException(configuracao.Rotulo);
        }

        return RegrasVendedor.DaVendaNova(VendedorEscolhido, Operador.Id, await VendedoresAsync(ct: ct));
    }

    /// <summary>O vendedor da venda para o cupom ("Vendedor: JOÃO" ou "Atendente: JOÃO"), do espelho; nulo sem vendedor.</summary>
    private async Task<(string? Nome, string Rotulo)> VendedorDoCupomAsync(Venda? venda, CancellationToken ct)
    {
        if (venda?.VendedorId is not { } id)
        {
            return (null, ConfiguracaoVendedor.Desligada.Rotulo);
        }

        var atendente = sessao.Identidade is { } identidade
            && await configuracoes.ObterBoolAsync(ChavesConfiguracao.AtendenteAoInvesVendedor, identidade.LojaId, ct);
        var nome = _nomesVendedores.GetValueOrDefault(id) ?? await consultas.NomeUsuarioAsync(id, ct);
        return (nome, new ConfiguracaoVendedor(false, false, atendente).Rotulo);
    }

    /// <summary>O nome do vendedor da venda relida (a recuperada, a da queda) para o cabeçalho da tela.</summary>
    private async Task ConhecerVendedorAsync(Venda? venda, CancellationToken ct)
    {
        if (venda?.VendedorId is { } id && !_nomesVendedores.ContainsKey(id) && await consultas.NomeUsuarioAsync(id, ct) is { } nome)
        {
            _nomesVendedores[id] = nome;
        }
    }

    /// <summary>Nome do cliente vinculado à venda atual (para a tela), do espelho.</summary>
    public async Task<string?> NomeClienteAsync(CancellationToken ct = default) =>
        Atual?.ClienteId is { } id ? (await consultas.ClienteAsync(id, ct))?.Nome : null;

    /// <summary>
    /// A venda só vai ao pagamento e à finalização com a sessão de caixa (C11a): a sem sessão tenta entrar na aberta
    /// (o caixa pode ter sido aberto depois da recuperação); se não der, é recusada antes de virar evento.
    /// </summary>
    private async Task ExigirSessaoDaVendaAsync(CancellationToken ct)
    {
        await VincularSessaoSeAusenteAsync(ct);
        if (caixa is not null && Atual is { SessaoCaixaId: null })
        {
            throw new RegraNegocioException(MensagemVendaSemSessao);
        }
    }

    public async Task<ResultadoFinalizacao> FinalizarAsync(CancellationToken ct = default)
    {
        var venda = Atual ?? throw new RegraNegocioException("Não há venda em andamento.");
        await ExigirSessaoDaVendaAsync(ct);
        var eventoId = IdGerador.Novo();
        // SYNC 17.5 (F3-B4, F3-B15): a maior versão comum anunciada; sem handshake, a v1 (a venda com complementos vai na v1
        // sem a baixa calculada no caixa, e a nuvem grava os complementos como antes).
        var versao = await repositorioCaixa.VersaoParaGravarAsync("venda.finalizada", FabricaEventos.VersoesVendaFinalizada, ct)
                     ?? FabricaEventos.VersaoSchemaVenda;
        // O comodato (F3-B40) só sobe na v3. Na demonstração (sem handshake, o recurso sempre disponível) a venda com
        // empréstimo grava a v3; fora dela, a v3 disponível já é a escolhida acima.
        // O pagamento em vale (F3-B46) também: sem a v3, a venda não sai (a nuvem antiga não baixaria o vale).
        var comVale = venda.PagamentosEmVale.Any();
        if ((Atual is { TotalEmprestados: > 0 } || comVale) && versao < FabricaEventos.VersaoVendaFinalizadaComodato
            && await repositorioCaixa.RecursoDisponivelAsync("venda.finalizada", FabricaEventos.VersaoVendaFinalizadaComodato, ct))
        {
            versao = FabricaEventos.VersaoVendaFinalizadaComodato;
        }

        if (comVale && versao < FabricaEventos.VersaoVendaFinalizadaComodato)
        {
            throw new RegraNegocioException(MensagemValeSemV3);
        }

        // A baixa interna (F3-B52) também só sobe na v3: na v1/v2 a avaria entraria como venda na nuvem (F3-B51).
        versao = await VersaoDaBaixaInternaAsync(venda, versao, ct);

        // Confere de novo na conclusão: a chave, o recurso e o limite podem ter mudado desde o empréstimo.
        await ConferirComodatoAsync(versao, ct);
        // F3-B47 (SYNC 8.5): o vale emitido numa troca deste caixa que a nuvem ainda não tem (o troca.registrada a subir ou
        // recusado) faz da troca uma dependência da venda: o crédito da troca imediata, o vale-troca impresso, o restante.
        var trocasDosVales = comVale
            ? await repositorioCaixa.TrocasNaoRefletidasDosValesAsync([.. venda.PagamentosEmVale.Select(p => p.ValeId!.Value)], ct)
            : new Dictionary<Guid, TrocaDoValeNaoRefletida>();
        // F3-B48: o vale avulso deste caixa cujo vale.emitido a nuvem ainda não tem faz do vale uma dependência (SYNC 8.5).
        var avulsosDosVales = comVale
            ? await repositorioCaixa.ValesEmitidosNaoRefletidosAsync([.. venda.PagamentosEmVale.Select(p => p.ValeId!.Value)], ct)
            : new Dictionary<Guid, bool>();
        long sequencia;
        try
        {
            venda.Finalizar(relogio.Agora, eventoId);
            // O cliente do cadastro rápido deste caixa (F3-B38): a venda declara a pessoa como dependência (SYNC 8.5).
            var clienteLocal = await pessoasLocais.EhLocalAsync(venda.ClienteId, ct);
            var evento = FabricaEventos.VendaFinalizada(venda, eventoId, versao, clienteLocal);
            // O vale nasce no troca.registrada, que sobe antes: a nuvem retém a venda se a troca falhou (SYNC 8.5, 45d).
            if (trocasDosVales.Count > 0 || avulsosDosVales.Count > 0)
            {
                evento = evento with
                {
                    Dependencias =
                    [
                        .. evento.Dependencias,
                        .. trocasDosVales.Values.Select(t => t.TrocaId).Distinct().Select(FabricaEventosTroca.Dependencia),
                        .. avulsosDosVales.Keys.Select(FabricaEventosVale.Dependencia),
                    ],
                };
            }

            // F3-B63 (PDV 24.1): a conversão do orçamento importado sobe logo depois da venda, no mesmo commit.
            sequencia = await repositorio.EncerrarAsync(venda, evento, ct: ct, seguintes: await EventosDoOrcamentoAsync(venda, ct));
        }
        catch
        {
            await VoltarAoGravadoAsync(Atual?.PromocoesEmVigor);
            throw;
        }

        Atual = null;
        _semEstoqueLiberados.Clear();
        AvisoEstoque = null;
        log.LogInformation("Venda {Numero} finalizada: total {Total}, troco {Troco}, evento {Sequencia}", venda.NumeroExibicao, venda.Total, venda.Troco, sequencia);

        var avisos = new List<string>();
        var texto = await EmitirEImprimirAsync(venda, avisos, ct);
        if (venda.TotalEmprestados > 0)
        {
            await ImprimirTermoComodatoAsync(venda, avisos, ct);
        }

        // O cupom de troca automático (F3-B49; D95): só com pdv.imprime_cupom_troca ligada e a troca anunciada.
        await ImprimirCupomTrocaAutomaticoAsync(venda, avisos, ct);

        // O vale da troca imediata sai agora, com o saldo que restou (o inteiro, se a venda não pagou com ele; F3-B47).
        if (CreditoTrocaPendente is { } pendente
            && await ImprimirCreditoPendenteAsync(pendente.Valor - venda.PagamentosEmVale.Where(p => p.ValeId == pendente.ValeId).Sum(p => p.Valor), ct) is { } avisoVale)
        {
            avisos.Add(avisoVale);
        }

        // 16.2/19.4 e dono (I4, decisão 63): a gaveta ligada abre só com algum pagamento de forma "Abrir gaveta" (o PIX e
        // o cartão, não); desligada, nada sai para ela.
        var abremGaveta = (await formas.FormasPagamentoAsync(ct)).Where(f => f.AbrirGaveta).Select(f => f.Id).ToHashSet();
        if (await gaveta.AbrirNaVendaAsync(venda.PagamentosAtivos.Any(p => abremGaveta.Contains(p.FormaPagamentoId)), ct) is { } avisoGaveta)
        {
            avisos.Add(avisoGaveta);
        }

        if (caixa is not null)
        {
            // A faixa do limite de gaveta (20.4) acompanha cada venda paga.
            await caixa.AtualizarGavetaAsync(ct);
        }

        await sincronizacao.AcordarAsync(ct);
        return new ResultadoFinalizacao(venda, sequencia, texto, avisos);
    }

    public Task CancelarVendaAsync(string motivo, CancellationToken ct = default) => CancelarVendaAsync(motivo, null, ct);

    /// <summary>
    /// Cancela a venda em andamento (Shift+F4, PDV 13.2): motivo em texto livre de 15 a 255 caracteres (O6 do dono). A
    /// tela pede a liberação do supervisor a quem não tem <c>pdv.venda.cancelar_venda_aberta</c> (fora do perfil do
    /// operador, O6); quem liberou vira o <c>cancelamento_autorizado_por_id</c> e a auditoria <c>liberacao</c>. O serviço
    /// confere a permissão também, sem confiar só na tela (como o cancelamento da venda paga e a reimpressão).
    /// </summary>
    public async Task CancelarVendaAsync(string motivo, LiberacaoConcedida? liberacao, CancellationToken ct = default)
    {
        var venda = Atual ?? throw new RegraNegocioException("Não há venda em andamento.");
        var (total, itens) = (venda.Total, venda.QtdItens);
        if (liberacao is null && !Operador.Tem(PermissoesPdv.CancelarVendaAberta))
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemSemPermissao);
        }

        if (liberacao is not null && !liberacao.Supervisor.Tem(PermissoesPdv.CancelarVendaAberta))
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão para cancelar a venda em andamento.");
        }

        // O pagamento em vale sai antes (Del no pagamento, que libera a reserva): a venda cancelada não leva vale (F3-B46).
        if (venda.PagamentosEmVale.Any())
        {
            throw new RegraNegocioException("Remova antes o pagamento em vale (Del na tela de pagamento) e então cancele a venda.");
        }

        try
        {
            await VincularSessaoSeAusenteAsync(ct);
            // A venda sem sessão (da 1B, sem caixa aberto) ou de uma sessão que não é mais a aberta neste terminal não vira
            // `venda.cancelada` B: a nuvem recusaria o documento sem a sessão (ou fora dela) e o caixa ficaria preso nela.
            var foraDaSessao = caixa is not null && (venda.SessaoCaixaId is null || venda.SessaoCaixaId != sessao.SessaoCaixaId);
            venda.Cancelar(Operador.Id, motivo, relogio.Agora, liberacao?.Supervisor.Id);
            if (foraDaSessao || !await repositorioCaixa.TipoAceitoAsync("venda.cancelada", FabricaEventos.VersaoSchemaVenda, ct))
            {
                // T13 com a nuvem que ainda não aplica o `venda.cancelada` (API entre o C6b e o C7, só em homologação), ou a
                // venda fora da sessão aberta: o caixa não fica preso na venda — cancela como na 1B, sem evento, e a ação
                // do catálogo sobe na auditoria.
                await repositorio.EncerrarAsync(
                    venda,
                    null,
                    new RegistroAuditoria("cancelar", Operador.Id, "vendas", venda.Id,
                        $"Venda {venda.NumeroExibicao} em andamento cancelada (R$ {NumeroBr.Dinheiro(total)}, {itens} itens): {motivo}"),
                    ct);
            }
            else
            {
                var eventoId = IdGerador.Novo();
                await repositorio.EncerrarAsync(
                    venda,
                    FabricaEventos.VendaCancelada(venda, eventoId, await pessoasLocais.EhLocalAsync(venda.ClienteId, ct)),
                    new RegistroAuditoria("venda_cancelada", Operador.Id, "venda", venda.Id, $"Venda {venda.NumeroExibicao} cancelada: {venda.MotivoCancelamento}",
                        liberacao?.Supervisor.Id),
                    ct);
            }

            if (liberacao is not null)
            {
                // Depois do commit da venda (o `cancelamento_autorizado_por_id` já foi com ela), como a liberação do limite de
                // gaveta: o `EncerrarAsync` grava uma auditoria só.
                await terminal.RegistrarAuditoriaAsync("liberacao", Operador.Id, "vendas", venda.Id,
                    $"Cancelamento da venda {venda.NumeroExibicao} em andamento (R$ {NumeroBr.Dinheiro(total)}) liberado por {liberacao.Supervisor.Nome}",
                    "PDV › Venda", liberacao.Supervisor.Id, ct, liberacao.Motivo);
            }
        }
        catch
        {
            await VoltarAoGravadoAsync(Atual?.PromocoesEmVigor);
            throw;
        }

        Atual = null;
        _semEstoqueLiberados.Clear();
        AvisoEstoque = null;
        // O orçamento importado volta a ficar livre para outro caixa (F3-B63): melhor esforço, offline vence em 2 h.
        await SoltarReservaOrcamentoAsync(venda.OrcamentoId);
        // A venda da troca imediata não concluída: o vale sai com o saldo livre (F3-B47).
        if (await ImprimirCreditoPendenteAsync(null, ct) is { } avisoVale)
        {
            log.LogWarning("Vale da troca imediata: {Aviso}", avisoVale);
        }

        await sincronizacao.AcordarAsync(ct);
    }

    // ---------------------------------------------------------------- suspender e recuperar (PDV 22.3, 29.3, 32.3; F3-B23)

    /// <summary>Sem o recurso da onda R3, suspender não existe neste caixa (a tecla bipa; esta é a guarda do serviço).</summary>
    public const string MensagemSuspensaoIndisponivel = "Suspender venda chega com a atualização da nuvem (onda R3): finalize ou cancele a venda.";

    /// <summary>A suspensa de outra sessão só passa para a atual com a confirmação da tela (22.3).</summary>
    public const string MensagemConfirmarOutraSessao = "Esta venda foi suspensa em outra sessão de caixa: confirme para passá-la à sessão atual.";

    /// <summary>A localização das auditorias da suspensão (o ERP filtra por ela).</summary>
    public const string LocalizacaoSuspensao = "PDV › Venda";

    /// <summary>
    /// Suspender a venda existe neste caixa: o recurso da onda R3 (as telas novas do caixa ficam atrás dele até o anúncio da
    /// v2, F3-B30). Recuperar não depende dele: a suspensa nunca fica presa (ela bloqueia o fechamento).
    /// </summary>
    public Task<bool> SuspensaoDisponivelAsync(CancellationToken ct = default) => RecursoDaOndaAsync(ct);

    /// <summary><c>pdv.limite_venda_em_aberto</c> da loja (29.3; D15): nulo = sem limite (o padrão), 0 = não deixa suspender.</summary>
    public async Task<int?> LimiteVendaEmAbertoAsync(CancellationToken ct = default) =>
        sessao.Identidade is { } identidade
            ? await configuracoes.ObterInteiroOuNuloAsync(ChavesConfiguracao.LimiteVendaEmAberto, identidade.LojaId, null, ct)
            : null;

    /// <summary>As vendas suspensas deste caixa, da mais antiga à mais nova (a lista do <c>Ctrl+Shift+Espaço</c>, o F12 e o fechamento).</summary>
    public Task<IReadOnlyList<VendaSuspensaResumo>> SuspensasAsync(CancellationToken ct = default) => repositorio.SuspensasAsync(ct);

    /// <summary>A suspensa é de outra sessão que não a aberta (a recuperação pede a confirmação, 22.3).</summary>
    public bool DeOutraSessao(VendaSuspensaResumo suspensa) =>
        suspensa is not null && sessao.SessaoCaixa is { } aberta && suspensa.SessaoCaixaId != aberta.Id;

    /// <summary>
    /// <c>Ctrl+Espaço</c> (PDV 22.3; F3-B23) e o "Suspender (S)" do <c>Ctrl+N</c>: a venda da tela vai para <c>suspensa</c> e
    /// o caixa fica livre. Só com o recurso da onda; recusada com pagamento eletrônico lançado, sem item ativo e no limite
    /// <c>pdv.limite_venda_em_aberto</c> (contado na transação; 0 = não deixa suspender). A auditoria
    /// <c>venda_suspensa</c> vai no mesmo commit e sobe no lote com o recurso (<c>AcoesAuditoriaFase3</c>).
    /// </summary>
    public async Task<Venda> SuspenderAsync(CancellationToken ct = default)
    {
        var venda = Atual is { Aberta: true } aberta ? aberta : throw new RegraNegocioException("Não há venda em andamento.");
        if (!await SuspensaoDisponivelAsync(ct))
        {
            throw new RegraNegocioException(MensagemSuspensaoIndisponivel);
        }

        var limite = await LimiteVendaEmAbertoAsync(ct);
        await SuspenderGravandoAsync(venda, limite, "Venda {0} suspensa (R$ {1}, {2} itens)", ct);
        return venda;
    }

    /// <summary>
    /// 32.3: a venda da queda que o login de outro operador encontra fica suspensa (só com o recurso da onda; fora do
    /// limite, porque não se perde). Devolve se suspendeu.
    /// </summary>
    private async Task<bool> SuspenderDeOutroOperadorAsync(Venda venda, CancellationToken ct)
    {
        if (sessao.Operador is not { } operador || venda.OperadorId == operador.Id || !venda.Aberta
            || !venda.ItensAtivos.Any() || venda.PagamentosAtivos.Any(p => p.Eletronico) || !await SuspensaoDisponivelAsync(ct))
        {
            return false;
        }

        try
        {
            await SuspenderGravandoAsync(venda, null, "Venda {0} suspensa ao entrar outro operador no caixa (R$ {1}, {2} itens)", ct);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            // A suspensão recusada (a trava da desativação, D22, ou o banco) não perde nada: a venda reabre como antes.
            log.LogWarning(e, "Venda {Numero} de outro operador não pôde ser suspensa no login: reabre na tela", venda.NumeroExibicao);
            return false;
        }

        log.LogWarning("Venda {Numero} de outro operador suspensa no login (PDV 32.3)", venda.NumeroExibicao);
        return true;
    }

    /// <summary>
    /// Suspende e grava num commit. O preço parcelado confirmado sem o pagamento parcelado, que o <see cref="Venda.Suspender"/>
    /// desfaz, leva a auditoria <c>tipo_preco_alterado</c> antes da <c>venda_suspensa</c>, como toda saída do parcelado (F3-B18).
    /// </summary>
    private async Task SuspenderGravandoAsync(Venda venda, int? limite, string descricao, CancellationToken ct)
    {
        try
        {
            var (totalAntes, parcelado) = (venda.Total, venda.ParceladoSemPagamentoParcelado);
            venda.Suspender();
            var auditoria = new List<RegistroAuditoria>();
            if (parcelado && venda.TipoPreco != TipoPrecoVenda.Parcelado)
            {
                auditoria.Add(AuditoriaParcelado(venda, TipoPrecoVenda.Parcelado, totalAntes, venda.Total,
                    $"Preço parcelado desfeito na venda {venda.NumeroExibicao} (suspensa sem o pagamento parcelado)", null, null));
            }

            var texto = string.Format(NumeroBr.Cultura, descricao, venda.NumeroExibicao, NumeroBr.Dinheiro(venda.Total), venda.QtdItens);
            auditoria.Add(new RegistroAuditoria("venda_suspensa", Operador.Id, "venda", venda.Id, texto, Localizacao: LocalizacaoSuspensao));
            await repositorio.SuspenderAsync(venda, Operador.Id, limite, auditoria, ct);
        }
        catch
        {
            await VoltarAoGravadoAsync(Atual?.PromocoesEmVigor);
            throw;
        }

        Atual = null;
        _semEstoqueLiberados.Clear();
        AvisoEstoque = null;
        LimparAvisoLote();
    }

    /// <summary>
    /// Recupera a suspensa (Enter na lista do <c>Ctrl+Shift+Espaço</c> ou no F12; PDV 22.3): com o caixa livre e a sessão
    /// aberta (fora da conferência mostrada, decisão 89), a venda volta à tela em andamento com os preços de quando foi
    /// suspensa (F3-Q29 = (A): o snapshot da primeira inclusão, como a recuperada depois de uma queda), passa a ser de quem
    /// recupera e, quando é de outra sessão, da sessão atual — só com <paramref name="transferir"/> (a confirmação da tela)
    /// e sem pagamento lançado. Não depende do recurso da onda. Auditoria <c>venda_recuperada</c> no mesmo commit.
    /// </summary>
    public async Task<Venda> RecuperarSuspensaAsync(Guid vendaId, bool transferir = false, CancellationToken ct = default)
    {
        if (VendaAberta)
        {
            throw new RegraNegocioException(RepositorioVendas.MensagemOutraVendaNaTela);
        }

        if (caixa is not null)
        {
            if (sessao.SessaoCaixa is null)
            {
                throw new RegraNegocioException(MensagemCaixaFechado);
            }

            await caixa.GarantirSemConferenciaMostradaAsync(ct);
        }

        var venda = await repositorio.ObterAsync(vendaId, ct) ?? throw new RegraNegocioException(MensagemVendaNaoEncontrada);
        if (!venda.Suspensa)
        {
            throw new RegraNegocioException($"A venda {venda.NumeroExibicao} não está suspensa.");
        }

        var sessaoAtual = caixa is null ? null : sessao.SessaoCaixaId;
        var deOutraSessao = venda.DeOutraSessao(sessaoAtual);
        if (deOutraSessao && !transferir)
        {
            throw new RegraNegocioException(MensagemConfirmarOutraSessao);
        }

        var anterior = venda.OperadorId;
        await RegistrarProdutosAsync(venda, ct);
        venda.Recuperar(Operador.Id, sessaoAtual);
        var descricao = $"Venda {venda.NumeroExibicao} suspensa recuperada (R$ {NumeroBr.Dinheiro(venda.Total)})"
                        + (deOutraSessao ? " e passada para a sessão de caixa aberta" : string.Empty)
                        + (anterior != Operador.Id ? " por outro operador" : string.Empty);
        await repositorio.RecuperarSuspensaAsync(
            venda, new RegistroAuditoria("venda_recuperada", Operador.Id, "venda", venda.Id, descricao, Localizacao: LocalizacaoSuspensao), ct);
        Atual = venda;
        _semEstoqueLiberados.Clear();
        AvisoEstoque = null;
        LimparAvisoLote();
        await ConhecerVendedorAsync(venda, ct);
        log.LogInformation("Venda suspensa {Numero} recuperada ({Itens} itens)", venda.NumeroExibicao, venda.QtdItens);
        return venda;
    }

    /// <summary>
    /// Del na lista das suspensas (ou <c>Ctrl+Del</c> no F12) para a suspensa de outra sessão de caixa com pagamento lançado
    /// (PDV 22.3; D137 item 2): ela não passa para a sessão atual (<see cref="Venda.MensagemRecuperarComPagamentoDeOutraSessao"/>),
    /// então se cancela direto, sem voltar à tela (<c>suspensa → cancelada</c>, MD 4.x). Como a venda fora da sessão aberta
    /// do Shift+F4 (T13), sai sem o <c>venda.cancelada</c> — a nuvem recusaria o documento fora da sessão —, com a auditoria
    /// <c>cancelar</c>; o motivo, a permissão <c>pdv.venda.cancelar_venda_aberta</c> e a liberação do supervisor são os do
    /// Shift+F4. A suspensa da sessão aberta, ou sem pagamento, segue pela recuperação (<see cref="RecuperarSuspensaAsync"/>).
    /// </summary>
    public async Task<Venda> CancelarSuspensaDeOutraSessaoAsync(Guid vendaId, string motivo, LiberacaoConcedida? liberacao, CancellationToken ct = default)
    {
        if (liberacao is null && !Operador.Tem(PermissoesPdv.CancelarVendaAberta))
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemSemPermissao);
        }

        if (liberacao is not null && !liberacao.Supervisor.Tem(PermissoesPdv.CancelarVendaAberta))
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão para cancelar a venda em andamento.");
        }

        if (VendaAberta)
        {
            throw new RegraNegocioException(RepositorioVendas.MensagemOutraVendaNaTela);
        }

        var venda = await repositorio.ObterAsync(vendaId, ct) ?? throw new RegraNegocioException(MensagemVendaNaoEncontrada);
        if (!venda.Suspensa)
        {
            throw new RegraNegocioException($"A venda {venda.NumeroExibicao} não está suspensa.");
        }

        var sessaoAtual = caixa is null ? null : sessao.SessaoCaixaId;
        if (!venda.DeOutraSessao(sessaoAtual) || !venda.PagamentosAtivos.Any())
        {
            // Só o caso que a recuperação recusa: o resto volta à tela e se cancela pelo Shift+F4, com o evento.
            throw new RegraNegocioException("Esta venda suspensa se cancela pela recuperação: recupere-a e cancele (Shift+F4).");
        }

        var (total, itens) = (venda.Total, venda.QtdItens);
        await RegistrarProdutosAsync(venda, ct);
        venda.Cancelar(Operador.Id, motivo, relogio.Agora, liberacao?.Supervisor.Id);
        await repositorio.EncerrarAsync(
            venda,
            null,
            new RegistroAuditoria("cancelar", Operador.Id, "vendas", venda.Id,
                $"Venda {venda.NumeroExibicao} suspensa em outra sessão de caixa cancelada (R$ {NumeroBr.Dinheiro(total)}, {itens} itens): {venda.MotivoCancelamento}",
                liberacao?.Supervisor.Id, LocalizacaoSuspensao),
            ct);
        if (liberacao is not null)
        {
            await terminal.RegistrarAuditoriaAsync("liberacao", Operador.Id, "vendas", venda.Id,
                $"Cancelamento da venda suspensa {venda.NumeroExibicao} (R$ {NumeroBr.Dinheiro(total)}) liberado por {liberacao.Supervisor.Nome}",
                LocalizacaoSuspensao, liberacao.Supervisor.Id, ct, liberacao.Motivo);
        }

        log.LogWarning("Venda suspensa {Numero} de outra sessão de caixa cancelada sem evento ({Itens} itens)", venda.NumeroExibicao, itens);
        await sincronizacao.AcordarAsync(ct);
        return venda;
    }

    /// <summary>
    /// O que as suspensas deste caixa tiram do saldo estimado (SYNC 15.2; PDV 29.1): a mesma conta da venda da tela
    /// (<see cref="Venda.BaixasEstimadas"/>, com o snapshot da primeira inclusão), menos a <paramref name="excluir"/>.
    /// </summary>
    private async Task<Dictionary<Guid, decimal>> BaixasDasSuspensasAsync(Guid excluir, CancellationToken ct)
    {
        var baixas = new Dictionary<Guid, decimal>();
        foreach (var suspensa in await repositorio.SuspensasAsync(ct))
        {
            if (suspensa.Id == excluir || await repositorio.ObterAsync(suspensa.Id, ct) is not { } venda)
            {
                continue;
            }

            await RegistrarProdutosAsync(venda, ct);
            foreach (var (produto, quantidade) in venda.BaixasEstimadas())
            {
                baixas[produto] = baixas.GetValueOrDefault(produto) + quantidade;
            }
        }

        return baixas;
    }

    // ---------------------------------------------------------------- gestão de vendas (F12; PDV 13.3, 22.1, 22.2; C11b)

    /// <summary>A gestão de vendas cancela e reimprime com o caixa livre (o estorno mexe na gaveta, a reimpressão na impressora).</summary>
    public const string MensagemCaixaLivreGestao = "Finalize ou cancele a venda atual antes: a gestão de vendas exige o caixa livre.";

    public const string MensagemVendaNaoEncontrada = "Venda não encontrada neste caixa.";

    /// <summary>A <c>localizacao</c> da auditoria da reimpressão pelo F12 (o ERP filtra por ela).</summary>
    public const string LocalizacaoGestaoVendas = "PDV › Gestão de vendas";

    /// <summary>PDV 16.3 (projeção de status): a venda cancelada não se reimprime.</summary>
    public const string MensagemReimpressaoCancelada = "Venda cancelada: não há comprovante a reimprimir.";

    /// <summary>F12 (22.1): as vendas encerradas da sessão de caixa aberta, da mais nova à mais antiga; filtro por número ou CPF/CNPJ.</summary>
    public async Task<IReadOnlyList<VendaDaSessao>> VendasDaSessaoAsync(string? filtro = null, CancellationToken ct = default)
    {
        var aberta = sessao.SessaoCaixa ?? throw new RegraNegocioException(RepositorioCaixa.MensagemSemSessao);
        return await consultas.VendasDaSessaoAsync(aberta.Id, filtro, ct);
    }

    /// <summary>A venda gravada (Enter na gestão de vendas: itens, pagamentos e cancelamento).</summary>
    public async Task<Venda> ObterVendaAsync(Guid vendaId, CancellationToken ct = default) =>
        await repositorio.ObterAsync(vendaId, ct) ?? throw new RegraNegocioException(MensagemVendaNaoEncontrada);

    /// <summary>
    /// Antes do cancelamento da venda finalizada (Ctrl+Del na gestão de vendas ou F11 › 5; PDV 13.3): caixa livre, fora da
    /// confirmação da desativação (D22), o <c>venda.cancelada</c> anunciado pela nuvem (T13: o estorno não fica sem
    /// evento, o dinheiro sai da gaveta), a venda paga **da sessão aberta** (O6 do dono), o <c>venda.finalizada</c> dela
    /// não descartado no ERP (a nuvem não tem a venda descartada e recusaria o cancelamento para sempre) e a venda não
    /// cancelada nem devolvida fora do caixa (a projeção <c>vendas_status_pdv</c>, SYNC 16.3; F3-B29). Devolve os pagamentos com as
    /// formas de devolução (O22) e, com <c>pdv.cancelamento_devolve_vazios</c> (D29), os cascos vazios que voltam ao
    /// cliente.
    /// </summary>
    public async Task<CancelamentoPreparado> PrepararCancelamentoAsync(Guid vendaId, CancellationToken ct = default)
    {
        if (VendaAberta)
        {
            throw new RegraNegocioException(MensagemCaixaLivreGestao);
        }

        if (sincronizacao.Situacao.ConfirmandoDesativacao)
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemConfirmandoDesativacao);
        }

        var aberta = sessao.SessaoCaixa ?? throw new RegraNegocioException(RepositorioCaixa.MensagemSemSessao);
        // Decisão 89: o cancelamento tiraria a venda do calculado que a conferência já mostrada confere.
        if (await repositorioCaixa.ConferenciaMostradaAsync(aberta.Id, ct) is not null)
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemConferenciaMostrada);
        }

        if (!await repositorioCaixa.TipoAceitoAsync("venda.cancelada", FabricaEventos.VersaoSchemaVenda, ct))
        {
            throw new RegraNegocioException(Data.Outbox.GravadorOutbox.MensagemTipoNaoAnunciado("venda.cancelada", FabricaEventos.VersaoSchemaVenda));
        }

        var venda = await ObterVendaAsync(vendaId, ct);
        if (venda.Status == StatusVenda.Cancelada)
        {
            throw new RegraNegocioException($"A venda {venda.NumeroExibicao} já está cancelada.");
        }

        if (venda.Status != StatusVenda.Finalizada)
        {
            throw new RegraNegocioException("Só a venda finalizada é cancelada pela gestão de vendas.");
        }

        if (venda.SessaoCaixaId != aberta.Id)
        {
            throw new RegraNegocioException(Venda.MensagemCancelamentoForaDaSessao);
        }

        if (await consultas.FinalizadaDescartadaAsync(venda.Id, ct))
        {
            throw new RegraNegocioException(Venda.MensagemCancelamentoDescartada);
        }

        // SYNC 16.3 (F3-B29): a venda cancelada ou devolvida fora deste caixa (no ERP, em outro caixa) não se cancela aqui
        // de novo; a transação do cancelamento confere outra vez (o pull pode trazer a linha no meio).
        if ((await consultas.StatusNuvemAsync(venda.Id, ct))?.MotivoRecusaCancelamento(venda.NumeroExibicao) is { } recusa)
        {
            throw new RegraNegocioException(recusa);
        }

        // F3-B47 (D228): a venda com troca (deste caixa, ou a que a nuvem já tem como devolvida ou cancelada, D222) não se
        // cancela no caixa; sem resposta da nuvem em 3 s, segue com o que o caixa sabe.
        await ExigirSemTrocaAsync(venda.Id, venda.NumeroExibicao, ct);

        var pagamentos = venda.Pagamentos.Where(p => p.Status == StatusPagamento.Aprovado)
            .Select(p => new PagamentoACancelar(p, RegrasEstorno.Opcoes(p)))
            .ToList();
        var emprestados = new List<CascosADevolver>();
        foreach (var grupo in venda.CascosEmprestados.GroupBy(c => c.ProdutoVasilhameId))
        {
            var casco = await catalogo.ObterAsync(grupo.Key, ct);
            emprestados.Add(new CascosADevolver(grupo.Key, casco?.Descricao ?? "casco", grupo.Sum(c => c.Quantidade)));
        }

        return new CancelamentoPreparado(venda, pagamentos, await VaziosADevolverAsync(venda, ct), emprestados);
    }

    /// <summary>D29: com a chave da loja ligada (padrão), os vazios trazidos na venda voltam ao cliente; desligada, nada.</summary>
    private async Task<IReadOnlyList<CascosADevolver>> VaziosADevolverAsync(Venda venda, CancellationToken ct)
    {
        var loja = sessao.Identidade?.LojaId ?? venda.LojaId;
        if (!await configuracoes.ObterBoolAsync(ChavesConfiguracao.CancelamentoDevolveVazios, loja, ct))
        {
            return [];
        }

        // O casco do produto cheio vem do cadastro (o snapshot da venda já foi apagado no encerramento).
        await RegistrarProdutosAsync(venda, ct);
        var lista = new List<CascosADevolver>();
        foreach (var r in venda.VaziosTrazidos())
        {
            var casco = await catalogo.ObterAsync(r.ProdutoVasilhameId, ct);
            lista.Add(new CascosADevolver(r.ProdutoVasilhameId, casco?.Descricao ?? "casco", r.Devolvidos));
        }

        return lista;
    }

    /// <summary>
    /// Cancela a venda finalizada (PDV 13.3; <c>venda.cancelada</c> forma A): o gerente ou o encarregado (O6 do dono e a
    /// resposta de 05/11/2026, decisão 78: <c>pdv.venda.cancelar_venda_finalizada</c>, que no seed só os dois têm; o
    /// operador e o supervisor trazem a <paramref name="liberacao"/> de um deles). Só a venda da sessão de caixa aberta
    /// (<see cref="PrepararCancelamentoAsync"/>; a de caixa fechado não se cancela no PDV, D23). Cada pagamento volta como o
    /// operador escolheu (<paramref name="escolhas"/>, O22); a venda, os <c>estorno_venda</c> por forma, o evento e a
    /// auditoria vão num commit (<see cref="RepositorioCaixa.CancelarVendaFinalizadaAsync"/>), e só depois a gaveta abre
    /// (quando sai dinheiro).
    /// </summary>
    public async Task<ResultadoCancelamentoFinalizada> CancelarFinalizadaAsync(
        Guid vendaId,
        string motivo,
        IReadOnlyDictionary<Guid, string>? escolhas = null,
        LiberacaoConcedida? liberacao = null,
        CancellationToken ct = default)
    {
        var operador = Operador;
        if (!operador.Tem(PermissoesPdv.CancelarVendaFinalizada) && liberacao is null)
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemSemPermissao);
        }

        if (liberacao is not null && !liberacao.Supervisor.Tem(PermissoesPdv.CancelarVendaFinalizada))
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão para cancelar venda paga (gerente ou encarregado).");
        }

        var preparado = await PrepararCancelamentoAsync(vendaId, ct);
        var venda = preparado.Venda;
        var aberta = sessao.SessaoCaixa!;
        var dinheiro = await FormaDinheiroAsync(venda, ct);
        var cancelamento = venda.CancelarFinalizada(operador.Id, motivo, relogio.Agora, aberta.Id, dinheiro, escolhas, liberacao?.Supervisor.Id);
        var linhas = RepositorioCaixa.LinhasEstorno(aberta, venda, cancelamento, IdGerador.Novo);
        var evento = FabricaEventos.VendaCanceladaFinalizada(venda, cancelamento, linhas, IdGerador.Novo());
        var estornos = new JsonArray();
        foreach (var e in cancelamento.Estornos)
        {
            estornos.Add(new JsonObject
            {
                ["pagamento_venda_id"] = FormatoProtocolo.Uuid(e.PagamentoVendaId),
                ["forma"] = e.DescricaoForma,
                ["valor"] = FormatoProtocolo.Dinheiro(e.Valor),
                ["estorno"] = e.Estorno,
            });
        }

        var depois = new JsonObject
        {
            ["numero"] = venda.NumeroExibicao,
            ["total"] = FormatoProtocolo.Dinheiro(venda.Total),
            ["estornos"] = estornos,
            ["sai_da_gaveta"] = FormatoProtocolo.Dinheiro(cancelamento.SaiDaGaveta),
            ["cascos_devolvidos"] = preparado.Vazios.Sum(v => v.Quantidade),
        }.ToJsonString();
        List<RegistroAuditoria> auditoria =
        [
            new("venda_cancelada", operador.Id, "venda", venda.Id,
                $"Venda {venda.NumeroExibicao} finalizada cancelada (R$ {NumeroBr.Dinheiro(venda.Total)}): {venda.MotivoCancelamento}",
                liberacao?.Supervisor.Id, "PDV › Gestão de vendas", venda.MotivoCancelamento, Depois: depois),
        ];
        if (liberacao is not null)
        {
            auditoria.Add(new RegistroAuditoria("liberacao", operador.Id, "vendas", venda.Id,
                $"Cancelamento da venda paga {venda.NumeroExibicao} (R$ {NumeroBr.Dinheiro(venda.Total)}) liberado por {liberacao.Supervisor.Nome}",
                liberacao.Supervisor.Id, "PDV › Gestão de vendas", liberacao.Motivo, Depois: depois));
        }

        var sequencia = await repositorioCaixa.CancelarVendaFinalizadaAsync(venda, linhas, evento, ct, auditoria);
        log.LogInformation("Venda {Numero} finalizada cancelada: {Estornos} estorno(s), R$ {Gaveta} da gaveta, evento {Sequencia}",
            venda.NumeroExibicao, cancelamento.Estornos.Count, cancelamento.SaiDaGaveta, sequencia);

        var avisos = new List<string>();
        // A devolução em dinheiro é movimento do caixa: a gaveta ligada só abre com "abre nos movimentos" (decisão 63).
        if (cancelamento.SaiDaGaveta > 0m && await gaveta.AbrirNoMovimentoAsync(ct) is { } avisoGaveta)
        {
            avisos.Add(avisoGaveta);
        }

        if (caixa is not null)
        {
            await caixa.AtualizarGavetaAsync(ct);
        }

        await sincronizacao.AcordarAsync(ct);
        return new ResultadoCancelamentoFinalizada(venda, cancelamento, sequencia, Instrucoes(cancelamento, preparado.Vazios), avisos);
    }

    /// <summary>O que o operador faz no balcão depois do cancelamento (13.3; O22 e D29 do dono).</summary>
    public static IReadOnlyList<string> Instrucoes(CancelamentoFinalizada cancelamento, IReadOnlyList<CascosADevolver> vazios)
    {
        ArgumentNullException.ThrowIfNull(cancelamento);
        ArgumentNullException.ThrowIfNull(vazios);
        var lista = new List<string>();
        if (cancelamento.SaiDaGaveta > 0m)
        {
            lista.Add($"Devolva ao cliente R$ {NumeroBr.Dinheiro(cancelamento.SaiDaGaveta)} em dinheiro.");
        }

        foreach (var e in cancelamento.Estornos)
        {
            var valor = $"R$ {NumeroBr.Dinheiro(e.Valor)}";
            switch (e.Estorno)
            {
                case EstornoPagamento.PosCanceladoNaMaquininha:
                    lista.Add($"{e.DescricaoForma} de {valor}: cancelado na maquininha.");
                    break;
                case EstornoPagamento.PixDevolucaoManual:
                    lista.Add($"{e.DescricaoForma} de {valor}: devolvido pelo app do banco da loja.");
                    break;
                case EstornoPagamento.DinheiroNaoDevolvido:
                    lista.Add($"{e.DescricaoForma} de {valor}: não devolvido (fica na gaveta).");
                    break;
                case EstornoPagamento.CreditoCancelado:
                    lista.Add($"{e.DescricaoForma} de {valor}: lançamento cancelado.");
                    break;
            }
        }

        lista.AddRange(vazios.Select(v => $"Devolva ao cliente {v.Quantidade:0.###} casco(s) de {v.Descricao}."));
        return lista;
    }

    /// <summary>
    /// A forma da linha <c>estorno_venda</c> da devolução em dinheiro (O22): a Dinheiro da loja, a de um pagamento em
    /// dinheiro da venda ou a do espelho, na ordem do fechamento (a gaveta é uma só).
    /// </summary>
    private async Task<Guid> FormaDinheiroAsync(Venda venda, CancellationToken ct) =>
        (await formas.FormasPagamentoAsync(ct)).FirstOrDefault(f => f.TipoForma == "dinheiro")?.Id
        ?? venda.Pagamentos.FirstOrDefault(p => p.TipoForma == "dinheiro")?.FormaPagamentoId
        ?? (await formas.FormaDinheiroDoEspelhoAsync(ct))?.Id
        ?? (sessao.Identidade is { Demonstracao: true } ? Dinheiro.Id : throw new RegraNegocioException(MensagemSemFormaDinheiro));

    /// <summary>
    /// Reimprime o comprovante da venda finalizada (Ctrl+R na gestão de vendas, F11 › 4; PDV 22.2): o mesmo conteúdo do
    /// original (o da <c>fila_impressao</c>; sem ele, gerado de novo) com a marca "2ª VIA - REIMPRESSÃO" e a hora, e a
    /// auditoria <c>reimpressao</c>. A cancelada não se reimprime. Devolve o texto do comprovante (a impressora simulada).
    /// Não depende da sessão: a aba Vendas da Central (bloco G5) reimprime a venda de um caixa fechado e, aberta pelo
    /// login, sem operador logado: <paramref name="quem"/> é quem está na Central e <paramref name="localizacao"/> a dela.
    /// O comprovante gerado de novo leva o operador <b>da venda</b> (quem reimprime fica só na auditoria).
    /// <paramref name="autorizadoPorId"/>: quem emprestou a permissão com que a venda foi achada (a liberação da Central,
    /// para a venda de caixa fechado); vai no <c>autorizado_por_id</c> quando a reimpressão não pediu o supervisor.
    /// </summary>
    public async Task<(string Texto, IReadOnlyList<string> Avisos)> ReimprimirAsync(
        Guid vendaId, LiberacaoConcedida? liberacao = null, Operador? quem = null, string localizacao = LocalizacaoGestaoVendas,
        Guid? autorizadoPorId = null, CancellationToken ct = default)
    {
        var operador = quem ?? Operador;
        if (!operador.Tem(PermissoesPdv.Reimprimir) && liberacao is null)
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemSemPermissao);
        }

        var venda = await ObterVendaAsync(vendaId, ct);
        // A cancelada no caixa ou no ERP (a projeção vendas_status_pdv, SYNC 16.3; F3-B29): o comprovante não vale mais.
        if (venda.Status == StatusVenda.Cancelada || await consultas.StatusNuvemAsync(venda.Id, ct) is { Cancelada: true })
        {
            throw new RegraNegocioException(MensagemReimpressaoCancelada);
        }

        if (venda.Status != StatusVenda.Finalizada)
        {
            throw new RegraNegocioException("Só a venda finalizada tem comprovante.");
        }

        var original = await consultas.ComprovanteOriginalAsync(venda.Id, ct);
        if (original is null)
        {
            await RegistrarProdutosAsync(venda, ct);
            original = (await emissor.EmitirAsync(venda, await CabecalhoAsync(await NomeOperadorDaVendaAsync(venda, operador, ct), ct, venda), ct)).Impressao;
        }

        var agora = relogio.Agora;
        var conteudo = LayoutComprovanteVenda.Reimpressao(original, agora, sessao.FusoHorario, impressao.Colunas);
        await terminal.RegistrarAuditoriaAsync("reimpressao", operador.Id, "vendas", venda.Id,
            $"Reimpressão do comprovante da venda {venda.NumeroExibicao}" + (liberacao is null ? string.Empty : $", liberada por {liberacao.Supervisor.Nome}"),
            localizacao, liberacao?.Supervisor.Id ?? autorizadoPorId, ct, liberacao?.Motivo,
            new JsonObject { ["numero"] = venda.NumeroExibicao, ["documento"] = "cupom" }.ToJsonString());
        var avisos = new List<string>();
        if (await impressao.ImprimirAsync("cupom_reimpressao", venda.Id, conteudo, e => $"Reimpressão não impressa ({e}) — ficou na fila.", ct: ct,
                semImpressora: MensagemReimpressaoSemImpressora) is { } aviso)
        {
            avisos.Add(aviso);
        }

        return (impressao.Texto(conteudo), avisos);
    }

    /// <summary>
    /// F4 na tela do PIX (PDV 16.7; I4): imprime o QR da cobrança para o cliente ler do papel (o QR nativo da impressora
    /// ou a imagem) com o valor e o "copia e cola". Não é comprovante: a confirmação continua manual, pelo app do banco.
    /// Devolve o aviso (nulo = enviado à impressora).
    /// </summary>
    public async Task<string?> ImprimirCobrancaPixAsync(PixPreparado pix, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(pix);
        if (pix.Qrcode is not { } payload)
        {
            throw new RegraNegocioException("Esta forma de PIX não tem QR: o cliente digita a chave da loja.");
        }

        var venda = Atual ?? throw new RegraNegocioException("Não há venda em andamento.");
        var cabecalho = await CabecalhoAsync(ct);
        var conteudo = LayoutsCaixa.CobrancaPix(cabecalho.NomeLoja, venda.NumeroExibicao, pix.Valor, payload, pix.Chave, impressao.Colunas);
        // Só serve na frente do cliente: a falha fica cancelada (nunca sai horas depois pelo F7 com o QR de uma venda
        // encerrada) e, sem impressora, a tela diz que nada saiu.
        return await impressao.ImprimirAsync("cobranca_pix", venda.Id, conteudo, e => $"QR do PIX não impresso ({e}): mostre a tela ao cliente.", ct: ct,
            semImpressora: MensagemPixSemImpressora, novaTentativa: false);
    }

    public const string MensagemPixSemImpressora = "Sem impressora configurada neste caixa: mostre a tela ao cliente.";

    public const string MensagemReimpressaoSemImpressora = "Sem impressora configurada neste caixa: a 2ª via ficou só na tela.";

    public const string MensagemPesquisaSoNumeros =
        "Pesquisa só por números neste caixa: digite o código interno, o EAN ou o código adicional (sem letras).";

    /// <param name="soNumeros">
    /// A "pesquisa só por números" do terminal: só dígitos (letras recusadas), procurados nos códigos do produto — exato,
    /// depois os que começam e por fim os que contêm (<see cref="ICatalogoProdutos.PesquisarCodigoAsync"/>).
    /// </param>
    /// <returns>
    /// As linhas da pesquisa: na só por números, o código de uma embalagem (o DUN do fardo) dá a linha da embalagem, que
    /// entra como ela (<see cref="ProdutoPesquisado"/>); na por nome, sempre a unidade.
    /// </returns>
    /// <remarks>
    /// Colunas da pesquisa (F2-B36): a marca e a localização vêm do catálogo; aqui entram o promocional vigente agora e,
    /// com <c>pdv.exibe_estoque_busca</c> ligada na loja (no terminal real; a demonstração não tem estoque), o estoque
    /// estimado (o mesmo da inclusão, PDV 29.1, sem a venda em andamento).
    /// </remarks>
    /// <param name="somente">Só entre estes produtos: o filtro "Promoção" (<see cref="ProdutosEmPromocaoAsync"/>; F3-B36).</param>
    public async Task<IReadOnlyList<ProdutoPesquisado>> PesquisarAsync(
        string texto, bool soNumeros = false, IReadOnlyCollection<Guid>? somente = null, CancellationToken ct = default)
    {
        IReadOnlyList<ProdutoPesquisado> linhas;
        if (!soNumeros)
        {
            linhas = somente is null ? await catalogo.PesquisarAsync(texto, 50, ct) : await formas.PesquisarAsync(texto, somente, 50, ct);
        }
        else
        {
            var digitos = (texto ?? string.Empty).Trim();
            linhas = SoDigitos(digitos)
                ? somente is null ? await catalogo.PesquisarCodigoAsync(digitos, 50, ct) : await formas.PesquisarCodigoAsync(digitos, somente, 50, ct)
                : digitos.Length == 0 ? [] : throw new RegraNegocioException(MensagemPesquisaSoNumeros);
        }

        return await ComColunasAsync(linhas, ct);
    }

    /// <summary>
    /// As colunas da pesquisa F2 de um produto só (o promocional vigente e, com <c>pdv.exibe_estoque_busca</c> no terminal
    /// real, o estoque estimado sem a venda em andamento): a consulta de preço <c>Ctrl+L</c> mostra o mesmo estoque (PDV
    /// 27.1; Fase 3, F3-B26). <see cref="ProdutoPesquisado.Estoque"/> nulo e <see cref="ProdutoPesquisado.SemSaldoProprio"/>
    /// falso = a chave desligada (nada a mostrar).
    /// </summary>
    public async Task<ProdutoPesquisado> ColunasDaPesquisaAsync(ProdutoResolvido produto, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(produto);
        return (await ComColunasAsync([new ProdutoPesquisado(produto)], ct))[0];
    }

    /// <summary>O promocional vigente (só o menor que o varejo da linha) e o estoque estimado das linhas da pesquisa (F2-B36).</summary>
    private async Task<IReadOnlyList<ProdutoPesquisado>> ComColunasAsync(IReadOnlyList<ProdutoPesquisado> linhas, CancellationToken ct)
    {
        if (linhas.Count == 0)
        {
            return linhas;
        }

        var agora = relogio.Agora;
        IReadOnlyDictionary<Guid, decimal>? saldos = null;
        if (sessao.IdentidadeReal && sessao.Identidade is { } identidade
            && await configuracoes.ObterBoolAsync(ChavesConfiguracao.ExibeEstoqueBusca, identidade.LojaId, ct))
        {
            var estimados = await consultas.SaldosEstimadosAsync(linhas.Where(l => TemSaldoProprio(l.Produto)).Select(l => l.Produto.Id).Distinct().ToList(), ct);
            // As suspensas deste caixa (F3-B23) seguram a mercadoria no balcão: saem do estimado como na inclusão.
            var suspensas = await BaixasDasSuspensasAsync(Guid.Empty, ct);
            saldos = estimados.ToDictionary(e => e.Key, e => e.Value - suspensas.GetValueOrDefault(e.Key));
        }

        var vigentes = await PromocoesDeItemVigentesAsync(ct);
        return linhas.Select(l => l with
        {
            PrecoPromocional = l.EhEmbalagem ? null : Promocional(l.Produto),
            Estoque = saldos is not null && TemSaldoProprio(l.Produto) ? saldos.GetValueOrDefault(l.Produto.Id) : null,
            SemSaldoProprio = saldos is not null && !TemSaldoProprio(l.Produto),
        })
            .ToList();

        // Só o promocional que a venda cobraria em uma unidade: o do cadastro, se for o menor candidato do MotorPreco (o da
        // loja menor não destaca o geral), e sobre ele a promoção de item vigente (F3-B36).
        decimal? Promocional(ProdutoVenda p)
        {
            decimal? doCadastro = p.Precos is { } precos && precos.PromocaoVigenteEm(agora)
                && precos.PrecoPromocional is { } promocional && promocional < p.PrecoBase
                    ? promocional
                    : null;
            return PromocaoDoProduto(p, vigentes, doCadastro ?? p.PrecoBase)?.Preco ?? doCadastro;
        }
    }

    /// <summary>As promoções <paramref name="vigentes"/> que valem para o produto, sobre o preço dele agora; nulo sem nenhuma.</summary>
    public static PromocaoNaPrateleira? PromocaoDoProduto(ProdutoVenda produto, IReadOnlyList<Promocao> vigentes, decimal preco)
    {
        ArgumentNullException.ThrowIfNull(produto);
        ArgumentNullException.ThrowIfNull(vigentes);
        return vigentes.Count == 0 || !LinhaPromocao.TipoRecebe(produto.Tipo)
            ? null
            : PromocaoNaPrateleira.De(vigentes, produto.Id, (produto.Categorias ?? []).ToHashSet(), preco);
    }

    // ---------------------------------------------------------------- painel do item (PDV 9.1, 29.1; F3-B24)

    /// <summary>
    /// O que o painel do item mostra além da descrição e da quantidade × preço (PDV 9.1; Fase 3, F3-B24), só com o recurso
    /// da onda R3 (sem ele, o painel do 0.13.0): a origem do preço ("ATACADO a partir de 12"), o lote com o destaque da
    /// validade e, com <c>pdv.exibe_estoque_busca</c> ligada (no terminal real), o estoque estimado (PDV 29.1, o mesmo da
    /// inclusão: o espelho menos as vendas não refletidas, a venda da tela e as suspensas) ou, no combo, os combos
    /// montáveis. A foto vem à parte (<see cref="FotoDoItemAsync"/>), porque pode ir à rede.
    /// </summary>
    public async Task<PainelItem> PainelItemAsync(ItemVenda item, bool tituloCombo, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        if (Atual is not { } venda || !await RecursoDaOndaAsync(ct))
        {
            return PainelItem.Vazio;
        }

        var origem = tituloCombo || item.Kit is not null ? null : TextoOrigemPreco(item);
        string? lote = null;
        var situacao = SituacaoValidade.Normal;
        if (!tituloCombo && item.Lote is { } doItem)
        {
            lote = doItem.Texto;
            situacao = RegrasLote.Situacao(doItem.Validade, Hoje, await DiasAvisoVencimentoAsync(ct));
        }

        string? estoque = null;
        if (!item.Cancelado && sessao.IdentidadeReal && sessao.Identidade is { } identidade
            && await configuracoes.ObterBoolAsync(ChavesConfiguracao.ExibeEstoqueBusca, identidade.LojaId, ct))
        {
            estoque = tituloCombo && item.Kit is { } kit
                ? await TextoCombosMontaveisAsync(venda, kit, ct)
                : await TextoEstoqueEstimadoAsync(venda, item, ct);
        }

        return new PainelItem(origem, lote, situacao, estoque);
    }

    /// <summary>
    /// A foto do produto do item no painel (PDV 9.1; SYNC 6.12; D101 = F3-Q31 (A); F3-B24): só com
    /// <c>pdv.exibe_foto_produto</c> ligada na loja e o recurso da onda R3, e só do produto que tem foto (no combo, a do
    /// combo). O arquivo vem do cache local de imagens (<see cref="CacheImagens.ObterAsync"/>), baixado se faltar; sem ele
    /// (offline, falha, corrompida), <see cref="FotoItem.Caminho"/> nulo e a tela mostra o placeholder. Nunca lança por rede
    /// ou disco.
    /// </summary>
    public async Task<FotoItem?> FotoDoItemAsync(ItemVenda item, bool tituloCombo, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        if (imagens is null || sessao.Identidade is not { } identidade || !await RecursoDaOndaAsync(ct)
            || !await configuracoes.ObterBoolAsync(ChavesConfiguracao.ExibeFotoProduto, identidade.LojaId, ct))
        {
            return null;
        }

        var produtoId = tituloCombo && item.Kit is { } kit ? kit.ProdutoId : item.ProdutoId;
        return await FotoDoCadastroAsync(produtoId, ct);
    }

    /// <summary>
    /// A foto do produto na consulta de preço (<c>Ctrl+L</c>, PDV 27.1; D101: "no painel do item e na consulta"; F3-B26), com
    /// as mesmas condições do painel (<see cref="FotoDoItemAsync"/>): a chave <c>pdv.exibe_foto_produto</c>, o recurso da
    /// onda R3 e o produto com foto. Nunca lança por rede ou disco.
    /// </summary>
    public async Task<FotoItem?> FotoDoProdutoAsync(Guid produtoId, CancellationToken ct = default)
    {
        if (imagens is null || sessao.Identidade is not { } identidade || !await RecursoDaOndaAsync(ct)
            || !await configuracoes.ObterBoolAsync(ChavesConfiguracao.ExibeFotoProduto, identidade.LojaId, ct))
        {
            return null;
        }

        return await FotoDoCadastroAsync(produtoId, ct);
    }

    private async Task<FotoItem?> FotoDoCadastroAsync(Guid produtoId, CancellationToken ct)
    {
        var foto = await formas.FotoProdutoAsync(produtoId, ct);
        if (!foto.Tem)
        {
            return null;
        }

        return new FotoItem(foto.Sha256!, await imagens!.ObterAsync(foto.Url, foto.Sha256, ct));
    }

    /// <summary>A imagem que o painel mostra agora (o descarte LRU do cache não a apaga; F3-B24).</summary>
    public void MarcarFotoEmUso(string? sha256) => imagens?.MarcarEmUso(sha256);

    /// <summary>
    /// Quanto a tela da venda espera pelo download do logotipo antes de abrir (F3-B25): passado isso, abre sem esperar, e o
    /// download segue em segundo plano para o cupom seguinte (o download tem o prazo próprio de 15 s).
    /// </summary>
    public static readonly TimeSpan EsperaLogotipo = TimeSpan.FromSeconds(3);

    /// <summary>
    /// Baixa o logotipo da loja para o cupom <b>antes de liberar vendas</b> (SYNC 6.12; F3-B25): a tela da venda chama ao
    /// abrir. Já no cache (o mesmo sha256 do espelho), nada vai à rede; mudou (o ERP trocou o logotipo e o pull trouxe o
    /// sha256 novo) ou falta, baixa, esperando no máximo <paramref name="espera"/> (<see cref="EsperaLogotipo"/>). Sem
    /// internet, com a API recusando ou passado o prazo, segue sem esperar mais: o cupom sai sem o logotipo até o download
    /// dar certo, e a venda nunca trava por ele. Só com o recurso da onda R3; nunca lança por rede ou disco.
    /// </summary>
    public async Task PrepararLogotipoAsync(TimeSpan? espera = null, CancellationToken ct = default)
    {
        try
        {
            if (await LogotipoDaLojaAsync(ct) is not { } logo)
            {
                imagens?.MarcarLogotipo(null);
                return;
            }

            imagens!.MarcarLogotipo(logo.Sha256);
            if (await imagens.NoDiscoAsync(logo.Url, logo.Sha256, VarianteImagem.CupomMono, ct) is not null)
            {
                return;
            }

            // O download não é cancelado com a tela: passado o prazo, ele continua e grava no cache para o próximo cupom.
            var download = imagens.ObterAsync(logo.Url, logo.Sha256, VarianteImagem.CupomMono, CancellationToken.None);
            await Task.WhenAny(download, Task.Delay(espera ?? EsperaLogotipo, ct));
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            // O logotipo nunca impede a venda de abrir (SYNC 6.12): o cupom sai sem ele.
            log.LogWarning(e, "Logotipo do cupom não preparado: a venda abre sem esperar por ele");
        }
    }

    /// <summary>O logotipo da loja do terminal no espelho (a <c>cupom_mono</c>), ou nulo sem ele, sem o cache ou sem o recurso da onda.</summary>
    private async Task<(string Url, string Sha256)?> LogotipoDaLojaAsync(CancellationToken ct)
    {
        if (imagens is null || sessao.Identidade is not { } identidade || !await RecursoDaOndaAsync(ct))
        {
            return null;
        }

        var loja = await consultas.DadosLojaAsync(identidade.LojaId, ct);
        return loja is { LogotipoUrl: { } url, LogotipoSha256: { } sha256 } ? (url, sha256) : null;
    }

    /// <summary>
    /// O logotipo do cupom (F3-B25): o sha256 que vai na marca do cupom (<see cref="LogotipoEscPos"/>), só quando a imagem já
    /// está no disco e abre (o cupom nunca espera a rede e sai na hora, também offline). Fora do disco (o logotipo mudou
    /// durante o dia, ou o download antes da venda não deu certo), o cupom sai sem ele e o download começa em segundo plano
    /// para o próximo. O PNG que não abre fica registrado no log (<see cref="LogotiposCupom"/>) e o cupom sai sem ele. Só
    /// com o recurso da onda R3; nunca lança por rede ou disco.
    /// </summary>
    private async Task<string?> LogotipoDoCupomAsync(DadosLojaVenda loja, CancellationToken ct)
    {
        if (imagens is null || logotipos is null || loja is not { LogotipoUrl: { } url, LogotipoSha256: { } sha256 }
            || !await RecursoDaOndaAsync(ct))
        {
            return null;
        }

        imagens.MarcarLogotipo(sha256);
        if (await logotipos.LerAsync(sha256, ct) is not null)
        {
            return sha256;
        }

        if (await imagens.NoDiscoAsync(url, sha256, VarianteImagem.CupomMono, ct) is null)
        {
            _ = imagens.ObterAsync(url, sha256, VarianteImagem.CupomMono, CancellationToken.None);
        }

        return null;
    }

    /// <summary>
    /// A origem do preço do item no painel (PDV 9.1; os rótulos de <c>ROTULOS_ORIGEM_PRECO</c> do shared): "ATACADO a partir
    /// de 12", "MIX a partir de 6", "PROMOCIONAL"…; nula no combo (o preço é o da regra dele).
    /// </summary>
    public static string? TextoOrigemPreco(ItemVenda item)
    {
        ArgumentNullException.ThrowIfNull(item);
        var aPartir = item.LimiarPreco is { } limiar ? $" a partir de {limiar.ToString("0.###", NumeroBr.Cultura)}" : string.Empty;
        return item.OrigemPreco switch
        {
            OrigemPreco.Varejo => "Preço: VAREJO",
            OrigemPreco.Loja => "Preço: DA LOJA",
            OrigemPreco.Promocional => "Preço: PROMOCIONAL",
            OrigemPreco.Atacado => "Preço: ATACADO" + aPartir,
            OrigemPreco.Quantidade => "Preço: FAIXA POR QUANTIDADE" + aPartir,
            OrigemPreco.GrupoMix => "Preço: MIX" + aPartir,
            OrigemPreco.Parcelado => "Preço: PARCELADO",
            OrigemPreco.Manual => "Preço: DIGITADO",
            OrigemPreco.Balanca => "Preço: ETIQUETA DE BALANÇA",
            OrigemPreco.Orcamento => "Preço: ORÇAMENTO",
            OrigemPreco.Embalagem => "Preço: EMBALAGEM",
            _ => null,
        } + (item.Gelado ? " + GELADA" : string.Empty);
    }

    /// <summary>
    /// "Estoque est.: 37 UN" do produto do item (PDV 29.1): o mesmo da inclusão, com a venda da tela e as suspensas; nulo
    /// no produto sem saldo próprio (sem controle de estoque, produzido, serviço).
    /// </summary>
    private async Task<string?> TextoEstoqueEstimadoAsync(Venda venda, ItemVenda item, CancellationToken ct)
    {
        var produto = venda.ProdutosRegistrados.FirstOrDefault(p => p.Id == item.ProdutoId) ?? await catalogo.ObterAsync(item.ProdutoId, ct);
        if (produto is null || !TemSaldoProprio(produto))
        {
            return null;
        }

        var estimados = await EstimadosAsync(venda, [produto.Id], ct);
        return $"Estoque est.: {estimados.GetValueOrDefault(produto.Id).ToString("#,##0.###", NumeroBr.Cultura)} {produto.Unidade}";
    }

    /// <summary>
    /// "Combos montáveis: 4" (PDV 29.1): o menor ⌊saldo estimado do componente ÷ quantidade dele no combo⌋ entre as posições
    /// com saldo próprio, pelos componentes escolhidos nesta venda (com a troca, o da alternativa); nulo sem nenhuma posição
    /// com saldo próprio. O estimado já tira esta venda: é quantos combos ainda se montam com o que sobra.
    /// </summary>
    private async Task<string?> TextoCombosMontaveisAsync(Venda venda, DadosKit kit, CancellationToken ct)
    {
        if (kit.Quantidade <= 0m)
        {
            return null;
        }

        var porComponente = new Dictionary<Guid, decimal>();
        foreach (var linha in venda.LinhasDoCombo(kit.GrupoId))
        {
            var produto = venda.ProdutosRegistrados.FirstOrDefault(p => p.Id == linha.ProdutoId) ?? await catalogo.ObterAsync(linha.ProdutoId, ct);
            if (produto is not null && TemSaldoProprio(produto))
            {
                porComponente[produto.Id] = porComponente.GetValueOrDefault(produto.Id) + (linha.Quantidade / kit.Quantidade);
            }
        }

        if (porComponente.Count == 0)
        {
            return null;
        }

        var estimados = await EstimadosAsync(venda, porComponente.Keys.ToList(), ct);
        var montaveis = porComponente
            .Select(c => c.Value > 0m ? Math.Floor(Math.Max(0m, estimados.GetValueOrDefault(c.Key)) / c.Value) : decimal.MaxValue)
            .Min();
        return $"Combos montáveis: {montaveis.ToString("#,##0", NumeroBr.Cultura)}";
    }

    /// <summary>O estimado de cada produto (PDV 29.1; SYNC 15.2): o espelho − não refletidas − a venda da tela − as suspensas.</summary>
    private async Task<Dictionary<Guid, decimal>> EstimadosAsync(Venda venda, IReadOnlyCollection<Guid> produtos, CancellationToken ct)
    {
        var saldos = await consultas.SaldosEstimadosAsync(produtos, ct);
        var baixas = venda.BaixasEstimadas();
        var suspensas = await BaixasDasSuspensasAsync(venda.Id, ct);
        return produtos.ToDictionary(
            p => p,
            p => saldos.GetValueOrDefault(p) - baixas.GetValueOrDefault(p) - suspensas.GetValueOrDefault(p));
    }

    /// <summary>
    /// O produto tem saldo próprio na loja (o mesmo critério da conferência do saldo na inclusão, PDV 29.1): controla
    /// estoque e não é combo, produzido nem serviço.
    /// </summary>
    private static bool TemSaldoProprio(ProdutoVenda produto) =>
        produto.ControlaEstoque && produto.Tipo is not (TipoProduto.Kit or TipoProduto.Produzido) && produto.Tipo != "servico";

    private static bool SoDigitos(string? texto) => !string.IsNullOrEmpty(texto) && texto.All(char.IsAsciiDigit);

    private async Task<string?> EmitirEImprimirAsync(Venda venda, List<string> avisos, CancellationToken ct)
    {
        DocumentoEmitido documento;
        try
        {
            documento = await emissor.EmitirAsync(venda, await CabecalhoAsync(Operador.Nome, ct, venda), ct);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogError(e, "Falha ao gerar o comprovante da venda {Numero}", venda.NumeroExibicao);
            avisos.Add("Comprovante não gerado — use a reimpressão.");
            return null;
        }

        if (await impressao.ImprimirAsync(documento.TipoDocumentoImpressao, venda.Id, documento.Impressao,
                e => $"Cupom não impresso ({e}) — ficou na fila para reimpressão.", ct: ct) is { } aviso)
        {
            avisos.Add(aviso);
        }

        return impressao.Texto(documento.Impressao);
    }

    public const string FraseRodapePadrao = "Obrigado pela preferência!";

    /// <summary>
    /// Cabeçalho do comprovante (PDV 19.2): razão social, CNPJ, IE, endereço e telefone da loja do espelho
    /// <c>lojas</c> (os vazios caem na <c>empresa</c>), a frase do rodapé da loja e o logotipo do cache (F3-B25). A
    /// demonstração, sem a linha, usa os dados de exemplo.
    /// </summary>
    private Task<CabecalhoDocumento> CabecalhoAsync(CancellationToken ct) => CabecalhoAsync(Operador.Nome, ct);

    /// <summary>
    /// O nome de quem fez a venda, para o comprovante gerado de novo na reimpressão: quem reimprime (outro operador, a
    /// Central pelo login) não vira o operador da venda.
    /// </summary>
    private async Task<string> NomeOperadorDaVendaAsync(Venda venda, Operador quemReimprime, CancellationToken ct) =>
        venda.OperadorId == quemReimprime.Id ? quemReimprime.Nome
        : sessao.Operador is { } logado && logado.Id == venda.OperadorId ? logado.Nome
        : caixa is not null ? await caixa.NomeUsuarioAsync(venda.OperadorId, ct)
        : "outro operador";

    /// <param name="venda">A venda do cupom: o vendedor dela entra na linha "Vendedor: X" (F3-B28); nula fora do cupom.</param>
    private async Task<CabecalhoDocumento> CabecalhoAsync(string nomeOperador, CancellationToken ct, Venda? venda = null)
    {
        var loja = sessao.Identidade is { } identidade ? await consultas.DadosLojaAsync(identidade.LojaId, ct) : null;
        var (nomeVendedor, rotuloVendedor) = await VendedorDoCupomAsync(venda, ct);
        var nomesPromocoes = venda is null ? null : await promocoes.NomesAsync(venda.Itens.Select(i => i.PromocaoId).OfType<Guid>(), ct);
        var valesDoCupom = await ValesDoCupomAsync(venda, ct);
        var liberouBaixa = await QuemLiberouBaixaAsync(venda, nomeOperador, ct);
        if (loja is null)
        {
            return new CabecalhoDocumento(
                NomeLoja: sessao.NomeLoja,
                RazaoSocial: "GENESIS DEMONSTRAÇÃO LTDA",
                Cnpj: "00.000.000/0001-00",
                InscricaoEstadual: "ISENTO",
                Endereco: "Rua Exemplo, 123 - Centro",
                Telefone: null,
                NomeOperador: nomeOperador,
                FraseRodape: FraseRodapePadrao,
                VersaoApp: VersaoApp.Atual,
                FusoHorario: sessao.FusoHorario,
                NomeVendedor: nomeVendedor,
                RotuloVendedor: rotuloVendedor,
                Promocoes: nomesPromocoes,
                Vales: valesDoCupom,
                LiberouBaixaInterna: liberouBaixa);
        }

        return new CabecalhoDocumento(
            NomeLoja: loja.NomeLoja,
            RazaoSocial: loja.RazaoSocial,
            Cnpj: loja.Cnpj,
            InscricaoEstadual: loja.InscricaoEstadual,
            Endereco: loja.Endereco,
            Telefone: loja.Telefone,
            NomeOperador: nomeOperador,
            FraseRodape: loja.FraseRodape ?? FraseRodapePadrao,
            VersaoApp: VersaoApp.Atual,
            FusoHorario: sessao.FusoHorario,
            LogotipoSha256: await LogotipoDoCupomAsync(loja, ct),
            NomeVendedor: nomeVendedor,
            RotuloVendedor: rotuloVendedor,
            Promocoes: nomesPromocoes,
            Vales: valesDoCupom,
            LiberouBaixaInterna: liberouBaixa);
    }

    private Task<T> ExecutarAsync<T>(Func<Venda, T> acao, CancellationToken ct) => ExecutarAsync(acao, null, ct, null);

    private Task ExecutarAsync(Action<Venda> acao, CancellationToken ct) =>
        ExecutarAsync(
            v =>
            {
                acao(v);
                return true;
            },
            null,
            ct,
            null);

    /// <summary>
    /// Aplica a regra e grava (venda + auditoria) num commit. A tela nunca mostra o que não está gravado: qualquer
    /// falha — da regra, do saldo com o bloqueio ligado (<paramref name="estoque"/>: os produtos cujo saldo a operação
    /// muda, 29.1) ou do banco — devolve <see cref="Atual"/> ao último estado comitado.
    /// </summary>
    private async Task<T> ExecutarAsync<T>(
        Func<Venda, T> acao,
        Func<Venda, T, IReadOnlyList<RegistroAuditoria>>? auditoria,
        CancellationToken ct,
        Func<Venda, T, IReadOnlyCollection<Guid>>? estoque = null)
    {
        var venda = Atual ?? throw new RegraNegocioException("Não há venda em andamento.");
        // As de antes da ação: a inclusão recusada depois dela (o estoque, a gravação) não avança a lista nem a hora.
        var emVigor = venda.PromocoesEmVigor;
        try
        {
            // As promoções de agora entram na próxima inclusão ou aumento de quantidade (PDV 11.4; F3-B36).
            venda.DefinirPromocoes(new PromocoesDaVenda(await PromocoesDaLojaAsync(ct), relogio.Agora));
            var resultado = acao(venda);
            if (estoque is not null)
            {
                await ConferirEstoqueAsync(venda, estoque(venda, resultado), ct);
            }

            await repositorio.SalvarEmAndamentoAsync(venda, auditoria?.Invoke(venda, resultado) ?? [], ct);
            return resultado;
        }
        catch
        {
            await VoltarAoGravadoAsync(emVigor);
            throw;
        }
    }

    /// <param name="emVigor">As promoções da venda antes da operação recusada (<see cref="RegistrarProdutosAsync"/>).</param>
    private async Task VoltarAoGravadoAsync(PromocoesDaVenda? emVigor)
    {
        try
        {
            Atual = await repositorio.ObterVendaAtualAsync(CancellationToken.None);
            if (Atual is not null)
            {
                await RegistrarProdutosAsync(Atual, CancellationToken.None, emVigor);
            }
        }
        catch (Exception e)
        {
            // Mantém a exceção original para o operador. A regra do Core já desfaz a própria operação (Venda é atômica).
            log.LogError(e, "Falha ao reler a venda atual do banco local");
        }
    }
}
