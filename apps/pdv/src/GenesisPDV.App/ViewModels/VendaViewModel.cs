using System.Collections.ObjectModel;
using Avalonia.Threading;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Atalhos;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Sync.Cliente;

namespace GenesisPDV.App.ViewModels;

/// <summary>Tela principal de venda (PDV 9): campo de código sempre com foco; tudo pelo teclado.</summary>
public sealed partial class VendaViewModel : ViewModelBase, IDisposable
{
    private readonly ShellViewModel _shell;
    private readonly IServicoSincronizacao _sync;
    private readonly TimeZoneInfo _fuso = DiaOperacional.ObterFuso(null);
    private readonly DispatcherTimer _relogio;
    private readonly ServicoAtalhos _atalhos;
    private readonly Dictionary<string, System.Windows.Input.ICommand> _acoes;
    private DateTimeOffset? _ultimoPullVisto;

    /// <summary>
    /// O recurso da onda R3 (F3-B4) e o <c>pdv.altera_preco_pdv</c> da loja, relidos com o mapa (ao abrir a venda e depois
    /// de cada pull, <see cref="RecarregarAtalhosAsync"/>): o F6 › 3 e o <c>Ctrl+F6</c> (F3-B16) só aparecem com eles, e o
    /// <c>F8</c> (F3-B17) só com o recurso.
    /// </summary>
    private bool _recursoOnda;

    /// <summary>O <c>troca.registrada</c> v1 anunciado (F3-B47): sem ele, o Ctrl+T bipa com "Ação indisponível".</summary>
    private bool _recursoTroca;

    /// <summary>O F9 e o <c>ORC</c> + código (F3-B63): <c>pdv.orcamento_pdv</c> na loja e o <see cref="RecursoNuvem.OrcamentoR5"/>.</summary>
    private bool _orcamentoDisponivel;

    /// <summary>As operações do F11 › C que a nuvem anunciou (F3-B48), relidas com o mapa (<see cref="RecarregarAtalhosAsync"/>).</summary>
    public OperacoesVale OperacoesVale { get; private set; } = new(false, false, false);

    /// <summary>
    /// Só a chave <c>pdv.altera_preco_pdv</c> da loja, guardada à parte do recurso da onda: sem o recurso, o <c>Ctrl+F6</c>
    /// nem existe nesta versão (o F1 o lista em "Chegam numa próxima versão"); com o recurso e a chave desligada, ele está
    /// "Desligado na loja" (o F1 aponta o ERP).
    /// </summary>
    private bool _alterarPrecoNaLoja;

    /// <summary>
    /// Há venda suspensa neste caixa (F3-B23), relido com o mapa e a cada suspensão ou recuperação: sem o recurso da onda,
    /// o <c>Ctrl+Shift+Espaço</c> só aparece enquanto houver uma (a suspensa nunca fica presa: ela bloqueia o fechamento).
    /// </summary>
    private bool _haSuspensas;

    /// <summary>
    /// Há vendedor na loja (F3-B28; usuários ativos com "É Vendedor" e a loja), relido com o mapa: sem nenhum (a loja que não
    /// usa vendedor, D28), o <c>F7</c> fica fora da barra e o F1 o lista como desligado na loja, para não tomar o lugar de
    /// outra ação na barra.
    /// </summary>
    private bool _haVendedores;

    public VendaViewModel(ShellViewModel shell)
    {
        _shell = shell;
        ServicoVenda = shell.Servico<ServicoVenda>();
        Sessao = shell.Servico<SessaoTerminal>();
        _sync = shell.Servico<IServicoSincronizacao>();
        var preferencias = shell.Servico<ServicoHardware>().Preferencias;
        BarraBotoes = preferencias.BarraBotoes;
        PesquisaSoNumeros = preferencias.PesquisaSoNumeros;
        _atalhos = shell.Servico<ServicoAtalhos>();
        // As ações que esta versão do caixa já tem na tela de venda (F3-B13; PDV 28.1, 28.2), cada uma com o mesmo comando
        // de antes (as permissões, a liberação e o "Dialogo aberto" continuam nele). As do catálogo que faltam aqui chegam
        // com o bloco da tela delas: até lá, a tecla bipa com "Ação indisponível" e a ação fica fora da barra.
        _acoes = new(StringComparer.Ordinal)
        {
            [AcoesAtalho.PesquisarProduto] = PesquisarCommand,
            [AcoesAtalho.RemoverItem] = RemoverItemCommand,
            [AcoesAtalho.ConcluirVenda] = ConcluirCommand,
            [AcoesAtalho.GestaoVendas] = GestaoVendasCommand,
            [AcoesAtalho.NovaVenda] = NovaVendaCommand,
            [AcoesAtalho.Ajuda] = AjudaCommand,
            [AcoesAtalho.Quantidade] = QuantidadeCommand,
            [AcoesAtalho.CancelarVenda] = CancelarVendaCommand,
            [AcoesAtalho.Cliente] = ClienteCommand,
            [AcoesAtalho.DescontoAcrescimo] = DescontoCommand,
            // F3-B16 (PDV 10.5): só com pdv.altera_preco_pdv ligada e o recurso da onda (AcaoLigada).
            [AcoesAtalho.AlterarPreco] = AlterarPrecoCommand,
            // F3-B17 (PDV 11.2): só com o recurso da onda (AcaoLigada), porque grava a auditoria tipo_preco_alterado.
            [AcoesAtalho.TipoPreco] = AlternarTipoPrecoCommand,
            // F3-B18 (PDV 11.4): o Alt+G só com o recurso da onda (AcaoLigada), como as outras telas de preço da R3.
            [AcoesAtalho.Gelada] = AlternarGeladoCommand,
            // F3-B20 (PDV 27.3): o Alt+V só com o recurso da onda (AcaoLigada), como a lista dos lotes da inclusão.
            [AcoesAtalho.ProdutosVencidos] = ProdutosVencidosCommand,
            // F3-B26 (PDV 27.1, 27.2): o Ctrl+L e o Ctrl+P só com o recurso da onda (AcaoLigada), como as outras telas da R3.
            [AcoesAtalho.ConsultaPreco] = ConsultaPrecoCommand,
            [AcoesAtalho.TabelaPrecos] = TabelaPrecosCommand,
            // F3-B28 (PDV 15): o F7 Vendedor só com o recurso da onda (AcaoLigada), como as outras telas da R3.
            [AcoesAtalho.Vendedor] = VendedorCommand,
            // F3-B47 (PDV 23): o Ctrl+T Troca só com o troca.registrada anunciado (RecursoNuvem.TrocaR4; AcaoLigada).
            [AcoesAtalho.TrocaProdutos] = TrocaCommand,
            // F3-B49 (PDV 19.3; D95): o Ctrl+Shift+T Cupom de troca, com o mesmo portão do Ctrl+T (o cupom é lido nele).
            [AcoesAtalho.CupomTrocaUltima] = CupomTrocaCommand,
            // F3-B63 (PDV 24.1): o F9 só com pdv.orcamento_pdv e o orcamento.criado_no_caixa anunciado (OrcamentoR5; AcaoLigada).
            [AcoesAtalho.PedidosOrcamentos] = OrcamentoCommand,
            // F3-B23 (PDV 22.3): suspender só com o recurso da onda; recuperar também sem ele, enquanto houver suspensa.
            [AcoesAtalho.SuspenderVenda] = SuspenderCommand,
            [AcoesAtalho.RecuperarVenda] = VendasSuspensasCommand,
            [AcoesAtalho.MenuFuncoes] = FuncoesCommand,
            [AcoesAtalho.BloquearTerminal] = BloquearTelaCommand,
            [AcoesAtalho.SincronizarAgora] = SincronizarAgoraCommand,
            [AcoesAtalho.ConfiguracaoTerminal] = CentralCommand,
        };
        AplicarMapa(_atalhos.Mapa);
        // O pull que já tinha acontecido antes da tela fica com a leitura do CarregarAsync; os seguintes relêem os atalhos.
        _ultimoPullVisto = _sync.Situacao.UltimoPullSucessoEm;
        _sync.SituacaoAlterada += AoAlterarSituacao;
        AplicarSituacao(_sync.Situacao);
        _relogio = new DispatcherTimer(TimeSpan.FromSeconds(1), DispatcherPriority.Background, (_, _) => AtualizarHora());
        _relogio.Start();
        AtualizarHora();
        AtualizarTela();
    }

    private bool _encerrada;

    private void AoAlterarSituacao(object? sender, SituacaoSincronizacao s) => Dispatcher.UIThread.Post(() =>
    {
        if (!_encerrada)
        {
            AplicarSituacao(s);
        }
    });

    /// <summary>
    /// A tela saiu de vez (login, Central, fechamento; o shell chama): para o relógio de 1 s e solta o ciclo online. Sem isso
    /// cada tela de venda antiga continuava viva, recalculando a barra a cada segundo e a cada sincronização até fechar o app.
    /// </summary>
    public void Dispose()
    {
        _encerrada = true;
        _relogio.Stop();
        _sync.SituacaoAlterada -= AoAlterarSituacao;
    }

    /// <summary>O relógio de 1 s da tela está ligado (testes).</summary>
    internal bool Viva => !_encerrada && _relogio.IsEnabled;

    public ServicoVenda ServicoVenda { get; }

    /// <summary>Caixa da sessão aberta (sangria, reforço, movimentos, limite de gaveta, cascos, resumo; C10a/C10b).</summary>
    public ServicoCaixa ServicoCaixa => _shell.Servico<ServicoCaixa>();

    public T Servico<T>() where T : notnull => _shell.Servico<T>();

    public const string MensagemCaixaLivre = "Finalize ou cancele a venda atual antes: a função exige o caixa livre.";

    /// <summary>
    /// A tecla do botão ⚙ da barra (Central do PDV) com o mapa padrão: o F11 › 8. Com a tecla de Funções trocada no ERP,
    /// o botão mostra a dela (<see cref="TeclaDaCentral"/>).
    /// </summary>
    public const string TeclaCentral = "F11 › 8";

    /// <summary>O caminho da Central pelo teclado: a tecla do menu de Funções do mapa (sempre ligado) › 8.</summary>
    public string TeclaDaCentral => $"{Mapa.Da(AcoesAtalho.MenuFuncoes).Tecla} › 8";

    public SessaoTerminal Sessao { get; }

    public ObservableCollection<ItemLinhaViewModel> Itens { get; } = [];

    public string Loja => Sessao.NomeLoja;

    public string Caixa => $"Caixa {Sessao.Identidade?.NumeroCaixa:00}";

    public string Operador => $"Op.: {Sessao.Operador?.Nome ?? "-"}";

    /// <summary>Quantos botões cabem na barra (duas linhas de 8): os do mapa até <c>MaximoBotoesBarra - 1</c>, mais o ⚙.</summary>
    public const int MaximoBotoesBarra = 16;

    /// <summary>A legenda em texto (barra de botões desligada): a primeira metade dos botões da barra.</summary>
    [ObservableProperty]
    public partial string Legenda1 { get; set; } = string.Empty;

    /// <summary>A segunda metade dos botões da barra, com o ⚙ no fim.</summary>
    [ObservableProperty]
    public partial string Legenda2 { get; set; } = string.Empty;

    /// <summary>O mapa de atalhos que a tela está usando (F3-B13): a barra, a legenda, as teclas e o F1 saem dele.</summary>
    public MapaAtalhos Mapa { get; private set; } = MapaAtalhos.Padrao;

    /// <summary>As teclas mudaram (outro mapa depois do pull): a View troca as ligações de teclado.</summary>
    public event EventHandler? TeclasAlteradas;

    /// <summary>
    /// Barra de funções com botões (padrão; decisão 65): cada botão dispara o mesmo comando da tecla — as permissões e as
    /// liberações são as mesmas. Desligada na configuração do terminal, a legenda em texto (<see cref="Legenda1"/>).
    /// </summary>
    public bool BarraBotoes { get; }

    public bool BarraTexto => !BarraBotoes;

    /// <summary>Pesquisa de produto só por números (configuração do terminal; padrão desligada).</summary>
    public bool PesquisaSoNumeros { get; }

    /// <summary>
    /// Os botões da barra (PDV 9.1, 28.3): as ações habilitadas do mapa que este caixa já tem, por <c>ordem</c>, até caber,
    /// e o ⚙ da Central no fim.
    /// </summary>
    [ObservableProperty]
    public partial IReadOnlyList<AtalhoBarraViewModel> Atalhos { get; set; } = [];

    [ObservableProperty]
    public partial ItemLinhaViewModel? ItemSelecionado { get; set; }

    [ObservableProperty]
    public partial string CodigoEntrada { get; set; } = string.Empty;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(MultiplicadorTexto))]
    public partial decimal? MultiplicadorPendente { get; set; }

    public string MultiplicadorTexto => $"Qtd: {NumeroBr.Quantidade(MultiplicadorPendente ?? 1m).TrimEnd('0').TrimEnd(',')}";

    [ObservableProperty]
    public partial string UltimoItemTexto { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string CabecalhoVenda { get; set; } = string.Empty;

    /// <summary>
    /// A marca do tipo de preço Atacado ativo (<c>F8</c>, PDV 11.2; F3-B17), à direita do cabeçalho, com a tecla que volta
    /// ao varejo; nula no varejo e com o caixa livre.
    /// </summary>
    [ObservableProperty]
    public partial string? TipoPrecoAtivoTexto { get; set; }

    [ObservableProperty]
    public partial bool CaixaLivre { get; set; } = true;

    [ObservableProperty]
    public partial string ItensTexto { get; set; } = "Itens: 0";

    [ObservableProperty]
    public partial string SubtotalTexto { get; set; } = "0,00";

    [ObservableProperty]
    public partial string DescontosTexto { get; set; } = "0,00";

    [ObservableProperty]
    public partial string AcrescimosTexto { get; set; } = "0,00";

    [ObservableProperty]
    public partial string TotalTexto { get; set; } = "0,00";

    /// <summary>"Economia atacado: R$ 3,60" no rodapé dos totais (11.3.1); nulo sem atacado/mix.</summary>
    [ObservableProperty]
    public partial string? EconomiaTexto { get; set; }

    /// <summary>"Cascos descontados: 3 GARRAFA 600ML -7,50" (PDV 10.12, O14; C11c), já dentro dos descontos.</summary>
    [ObservableProperty]
    public partial string? CascosDescontadosTexto { get; set; }

    /// <summary>Dica informativa da barra: "Faltam 3 para o preço de atacado de …" (11.3.1).</summary>
    [ObservableProperty]
    public partial string? DicaPrecoTexto { get; set; }

    [ObservableProperty]
    public partial string PainelDescricao { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string PainelDetalhe { get; set; } = string.Empty;

    /// <summary>A origem do preço do item no painel ("Preço: ATACADO a partir de 12"; PDV 9.1; F3-B24); nula sem o recurso da onda.</summary>
    [ObservableProperty]
    public partial string? PainelOrigem { get; set; }

    /// <summary>O lote do item no painel ("Lote L-B (val. 05/12/2026)"; F3-B24), com o destaque da validade.</summary>
    [ObservableProperty]
    public partial string? PainelLote { get; set; }

    /// <summary>O lote do painel está vencido (vermelho; PDV 10.8).</summary>
    [ObservableProperty]
    public partial bool PainelLoteVencido { get; set; }

    /// <summary>O lote do painel vence no prazo do aviso (âmbar; PDV 10.8).</summary>
    [ObservableProperty]
    public partial bool PainelLoteAVencer { get; set; }

    /// <summary>"Estoque est.: 37 UN" ou "Combos montáveis: 4" (PDV 9.1, 29.1; com <c>pdv.exibe_estoque_busca</c>; F3-B24).</summary>
    [ObservableProperty]
    public partial string? PainelEstoque { get; set; }

    /// <summary>A foto do produto (PDV 9.1; <c>pdv.exibe_foto_produto</c>; F3-B24); nula sem foto, com a chave desligada ou no placeholder.</summary>
    [ObservableProperty]
    public partial Avalonia.Media.Imaging.Bitmap? PainelFoto { get; set; }

    /// <summary>
    /// O produto tem foto, mas ela não está disponível (sem internet e fora do cache, falha no download, arquivo que não abre):
    /// o placeholder no lugar dela, sem travar nada (SYNC 6.12).
    /// </summary>
    [ObservableProperty]
    public partial bool PainelFotoPlaceholder { get; set; }

    /// <summary>A consulta do painel em andamento: a resposta de um item que já não está selecionado é descartada.</summary>
    private int _consultaPainel;

    /// <summary>O sha256 da foto que o painel mostra (o mesmo item de novo não relê a imagem).</summary>
    private string? _fotoPainelSha;

    [ObservableProperty]
    public partial string? Mensagem { get; set; }

    [ObservableProperty]
    public partial bool MensagemEhErro { get; set; }

    [ObservableProperty]
    public partial bool VendaRecuperada { get; set; }

    [ObservableProperty]
    public partial string? TrocoTexto { get; set; }

    [ObservableProperty]
    public partial string? UltimoCupom { get; set; }

    [ObservableProperty]
    public partial DialogoViewModel? Dialogo { get; set; }

    [ObservableProperty]
    public partial string ConexaoTexto { get; set; } = "● Offline";

    /// <summary>Nível do indicador (PDV 30.2): verde (<see cref="ConexaoOk"/>), vermelho (<see cref="ConexaoFalha"/>) ou âmbar.</summary>
    [ObservableProperty]
    public partial bool ConexaoOk { get; set; }

    [ObservableProperty]
    public partial bool ConexaoFalha { get; set; }

    /// <summary>Último erro do sync, na dica do indicador.</summary>
    [ObservableProperty]
    public partial string? ConexaoDetalhe { get; set; }

    [ObservableProperty]
    public partial bool Online { get; set; }

    [ObservableProperty]
    public partial string PendentesTexto { get; set; } = "⇅ 0";

    [ObservableProperty]
    public partial string Hora { get; set; } = string.Empty;

    /// <summary>
    /// Aviso discreto da barra quando o caixa não tem impressora (PDV 6.2; I4): a venda segue normalmente e o cupom fica
    /// registrado para a reimpressão.
    /// </summary>
    public string? ImpressoraTexto => _shell.Servico<ServicoImpressao>().Configurada ? null : "🖶 Sem impressora";

    /// <summary>
    /// Ícone ⚠ da barra de status (Central do PDV, bloco G4; plano 4.1): o Painel de saúde tem item vermelho na última
    /// rodada (a barata, a cada minuto, ou a do Painel aberto). O clique abre a Central no Painel (com o caixa livre, como
    /// o ⚙). Nulo sem problema.
    /// </summary>
    [ObservableProperty]
    public partial string? SaudeTexto { get; set; }

    /// <summary>Os itens vermelhos, na dica do ícone.</summary>
    [ObservableProperty]
    public partial string? SaudeDica { get; set; }

    /// <summary>Selecionar outro item ou fechar um diálogo devolve o foco ao campo de código (a View observa).</summary>
    public event EventHandler? FocoNoCodigoSolicitado;

    /// <param name="mensagem">Aviso de quem trouxe à venda (abertura do caixa, operar no caixa de outro).</param>
    public async Task CarregarAsync(string? mensagem = null)
    {
        await RecarregarAtalhosAsync();
        VendaRecuperada = await ServicoVenda.RecuperarAsync();
        await _sync.AcordarAsync();
        AtualizarTela();
        if (VendaRecuperada)
        {
            // A queda pode ter vindo entre o último pagamento e a finalização: a venda volta paga, sem o cupom.
            MostrarMensagem(ServicoVenda.Atual is { Quitada: true }
                ? $"Venda recuperada após interrupção: ela já está paga. {Mapa.Da(AcoesAtalho.ConcluirVenda).Tecla} finaliza."
                : "Venda recuperada após interrupção.", erro: false);
        }
        else if (ServicoVenda.SuspensaNoLogin is { } suspensa)
        {
            // PDV 32.3 (F3-B23): a venda da queda era de outro operador e ficou suspensa (não se perde).
            await AtualizarSuspensasAsync();
            MostrarMensagem(
                $"A venda {suspensa.NumeroExibicao} (R$ {NumeroBr.Dinheiro(suspensa.Total)}) do operador anterior ficou suspensa: " +
                $"{Mapa.Da(AcoesAtalho.RecuperarVenda).Tecla} ou F12 para recuperar.", erro: false);
        }
        else if (mensagem is not null)
        {
            MostrarMensagem(mensagem, erro: false);
        }
    }

    /// <summary>
    /// Faixa amarela da sessão antiga (PDV 8.1): "Caixa aberto desde 28/10 08:02 — faça o fechamento"; com
    /// <c>pdv.bloqueia_sessao_dia_anterior</c>, avisa que nenhuma venda nova começa.
    /// </summary>
    [ObservableProperty]
    public partial string? AlertaSessao { get; set; }

    /// <summary>Faixa âmbar do limite de gaveta (PDV 20.4): a partir de 80% do limite, "sangria recomendada".</summary>
    [ObservableProperty]
    public partial string? AlertaGavetaAmbar { get; set; }

    /// <summary>Faixa âmbar do saldo estimado (PDV 29.1; O15 do dono): o último item deixou o saldo negativo.</summary>
    [ObservableProperty]
    public partial string? AlertaEstoque { get; set; }

    /// <summary>
    /// O aviso do lote da última inclusão (PDV 10.8, 27.3; F3-B20): "Lote não cadastrado", o saldo do lote menor (âmbar) ou
    /// o vencimento do produto sem "Solicita Lote PDV" (âmbar, ou vermelho com <see cref="AlertaLoteVencido"/>). Só avisa.
    /// </summary>
    [ObservableProperty]
    public partial string? AlertaLote { get; set; }

    [ObservableProperty]
    public partial bool AlertaLoteVencido { get; set; }

    /// <summary>Faixa vermelha do limite de gaveta (20.4): no limite, nenhuma venda nova começa até a sangria.</summary>
    [ObservableProperty]
    public partial string? AlertaGavetaVermelho { get; set; }

    /// <summary>
    /// F11 › 1/2 (PDV 20.1–20.2): sangria ou reforço com o caixa livre. Sem a permissão (o perfil do operador tem as duas,
    /// O5 do dono), pede a liberação; o tipo não anunciado pela nuvem e a D22 recusam antes de abrir o diálogo.
    /// </summary>
    public Task AbrirMovimentoCaixaAsync(string tipo) => Executar(async () =>
    {
        if (ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException(MensagemCaixaLivre);
        }

        var operador = Sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");
        var sangria = tipo == Data.Entidades.TipoMovimentoCaixa.Sangria;
        var permissao = sangria ? Core.Caixa.PermissoesPdv.Sangria : Core.Caixa.PermissoesPdv.Reforco;
        if (operador.Tem(permissao))
        {
            await AbrirMovimentoAsync(tipo, null);
            return;
        }

        PedirLiberacao(permissao, sangria ? "Sangria" : "Reforço", liberacao => AbrirMovimentoAsync(tipo, liberacao));
    });

    private async Task AbrirMovimentoAsync(string tipo, LiberacaoConcedida? liberacao)
    {
        var preparo = await ServicoCaixa.PrepararMovimentoAsync(tipo);
        AbrirDialogo(new DialogoMovimentoCaixaViewModel(this, tipo, preparo, liberacao));
    }

    /// <summary>Sangria ou reforço gravado: fecha o diálogo, mostra o comprovante na impressora simulada e a faixa nova.</summary>
    public void MovimentoRegistrado(ResultadoMovimentoCaixa resultado)
    {
        ArgumentNullException.ThrowIfNull(resultado);
        var m = resultado.Movimento;
        Dialogo = null;
        TrocoTexto = null;
        UltimoCupom = resultado.Relatorio;
        AtualizarTela();
        AtualizarGaveta();
        var texto = $"{(m.Tipo == Data.Entidades.TipoMovimentoCaixa.Sangria ? "Sangria" : "Reforço")} de R$ {NumeroBr.Dinheiro(m.Valor)} registrado(a).";
        MostrarMensagem(resultado.Avisos.Count > 0 ? $"{texto} {string.Join(" ", resultado.Avisos)}" : texto, erro: resultado.Avisos.Count > 0);
        FocoNoCodigoSolicitado?.Invoke(this, EventArgs.Empty);
    }

    /// <summary>F12 Movimentos (20.3), a partir da sangria ou do reforço; Esc volta a <paramref name="voltarPara"/>.</summary>
    public async Task AbrirMovimentosAsync(DialogoViewModel? voltarPara)
    {
        var lista = new DialogoMovimentosViewModel(this, voltarPara);
        await lista.AtualizarAsync();
        AbrirDialogo(lista);
    }

    /// <summary>
    /// F11 › 6 (21.6): com <c>pdv.relatorio.resumo_diario</c> (perfil do operador) ou a liberação; relê as chaves (o filtro
    /// segue <c>pdv.resumo_diario_modo</c>).
    /// </summary>
    public Task AbrirResumoDiarioAsync() => Executar(async () =>
    {
        await ServicoCaixa.CarregarRegrasAsync();
        var operador = Sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");
        if (operador.Tem(Core.Caixa.PermissoesPdv.ResumoDiario))
        {
            AbrirDialogo(new DialogoResumoDiarioViewModel(this, null));
            return;
        }

        PedirLiberacao(Core.Caixa.PermissoesPdv.ResumoDiario, "Resumo diário", liberacao =>
        {
            AbrirDialogo(new DialogoResumoDiarioViewModel(this, liberacao));
            return Task.CompletedTask;
        });
    });

    /// <summary>F11 › S (30.2): status detalhado da sincronização.</summary>
    public async Task AbrirStatusSyncAsync()
    {
        var status = new DialogoStatusSyncViewModel(this, _sync, _shell.Servico<Microsoft.EntityFrameworkCore.IDbContextFactory<Data.PdvDbContext>>());
        await status.AtualizarAsync();
        AbrirDialogo(status);
    }

    /// <summary>
    /// F11 › C Vales (PDV 23.2; F3-B48): as operações avulsas (emitir, resgatar em dinheiro, cancelar), só com o caixa livre
    /// e com alguma delas anunciada pela nuvem (relida aqui: o anúncio pode ter chegado depois do último mapa).
    /// </summary>
    public Task AbrirValesAsync() => Executar(async () =>
    {
        OperacoesVale = await ServicoVenda.OperacoesValeAsync();
        if (!OperacoesVale.Alguma)
        {
            throw new RegraNegocioException(ServicoVenda.MensagemValesIndisponivel);
        }

        if (ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException(ServicoVenda.MensagemValeComVendaAberta);
        }

        AbrirDialogo(new DialogoValesViewModel(this, OperacoesVale));
    });

    /// <summary>
    /// F11 › V (10.12): devolução avulsa de cascos. Com o caixa livre, a entrada dos vazios; com a venda em andamento
    /// (C11c), também o desconto nela pelo valor do casco — só antes do pagamento (F10), como os demais descontos.
    /// </summary>
    public Task AbrirVasilhamesAsync() => Executar(async () =>
    {
        if (ServicoVenda.Atual is { Status: StatusVenda.EmPagamento })
        {
            throw new RegraNegocioException("Volte aos itens (Esc no pagamento) para registrar cascos nesta venda.");
        }

        var dialogo = new DialogoVasilhamesViewModel(this);
        await dialogo.AtualizarAsync();
        AbrirDialogo(dialogo);
    });

    /// <summary>F11 › 3 (PDV 21.2): fechamento de caixa, só com o caixa livre; sem a permissão, pede a liberação.</summary>
    public Task FecharCaixaAsync() => Executar(async () =>
    {
        if (ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException(Data.Repositorios.RepositorioCaixa.MensagemVendaAberta);
        }

        // F3-Q28 = (A) (F3-B23): as suspensas da sessão bloqueiam o fechamento; a lista abre para recuperar ou cancelar.
        var suspensas = (await ServicoVenda.SuspensasAsync()).Count(v => v.SessaoCaixaId == Sessao.SessaoCaixaId);
        if (suspensas > 0)
        {
            await AbrirSuspensasAsync(Data.Repositorios.RepositorioCaixa.MensagemVendasSuspensas(suspensas, _atalhos.TeclaRecuperarVenda));
            return;
        }

        // O vale da troca imediata sem a venda seguinte sai antes do fechamento, com o saldo livre (F3-B47).
        if (await ServicoVenda.ImprimirCreditoPendenteAsync(null) is { } avisoVale)
        {
            MostrarMensagem(avisoVale, erro: true);
        }

        var operador = Sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");
        if (operador.Tem(Core.Caixa.PermissoesPdv.FecharCaixa))
        {
            await _shell.IrParaFechamentoAsync();
            return;
        }

        PedirLiberacao(Core.Caixa.PermissoesPdv.FecharCaixa, "Fechar caixa", liberacao => _shell.IrParaFechamentoAsync(liberacao: liberacao));
    });

    /// <summary>
    /// F11 › 8 ou o ⚙ da barra (Central do PDV, bloco G3; PDV 6): a Central com o operador logado e as permissões dele,
    /// só com o caixa livre e fora da confirmação de desativação (D22). A aba 3 (Impressora e gaveta, a configuração de
    /// antes) pede ela mesma a liberação de <c>pdv.config.terminal</c> a quem não a tem.
    /// </summary>
    /// <param name="aba">A aba em que a Central abre (nula = o Painel de saúde).</param>
    public Task AbrirCentralAsync(string? aba = null) => Executar(() =>
    {
        if (ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException(MensagemCaixaLivre);
        }

        if (_sync.Situacao.ConfirmandoDesativacao)
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemConfirmandoDesativacao);
        }

        var operador = Sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");
        _shell.IrParaCentralPelaVenda(operador, aba);
        return Task.CompletedTask;
    });

    /// <summary>
    /// F3 no F12 (Central do PDV, bloco G5): as vendas dos caixas anteriores, na Central › 1 Vendas (as mesmas regras do
    /// ⚙: o caixa livre e fora da confirmação da desativação). Com a venda em andamento, o F12 fica com a mensagem.
    /// </summary>
    public Task AbrirVendasNaCentralAsync()
    {
        if (ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException(MensagemCaixaLivre);
        }

        if (_sync.Situacao.ConfirmandoDesativacao)
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemConfirmandoDesativacao);
        }

        FecharDialogo();
        return AbrirCentralAsync(Servicos.Diagnostico.AbasCentral.Vendas.Codigo);
    }

    /// <summary>
    /// F3 no F11 › S (Central do PDV, bloco G7): a lista completa na Central › 4 Sincronização (as mesmas regras do ⚙: o
    /// caixa livre e fora da confirmação da desativação). Com a venda em andamento, o F11 › S fica com a mensagem.
    /// </summary>
    public Task AbrirSincronizacaoNaCentralAsync()
    {
        if (ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException(MensagemCaixaLivre);
        }

        if (_sync.Situacao.ConfirmandoDesativacao)
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemConfirmandoDesativacao);
        }

        FecharDialogo();
        return AbrirCentralAsync(Servicos.Diagnostico.AbasCentral.Sincronizacao.Codigo);
    }

    /// <summary>
    /// Ctrl+Del na aba Vendas da Central, numa venda paga do caixa aberto: o F12 com essa venda escolhida e o cancelamento
    /// de sempre (13.3; o gerente ou o encarregado, os demais pedem a liberação de um deles). Se ela não estiver na lista do F12, nada é aberto.
    /// </summary>
    public Task CancelarVendaDaCentralAsync(Guid vendaId) => AbrirGestaoVendasAsync(async lista =>
    {
        if (lista.Linhas.FirstOrDefault(l => l.Venda.Id == vendaId) is not { } linha)
        {
            lista.Erro = "A venda escolhida na Central não está no caixa aberto.";
            return;
        }

        lista.Selecionada = linha;
        await lista.CancelarSelecionadaCommand.ExecuteAsync(null);
    });

    /// <summary>
    /// F11 › 9 (PDV 19.4; dono, I4): abrir a gaveta sem venda, com <c>pdv.gaveta.abrir_avulsa</c> (fora do perfil do
    /// operador: o supervisor libera) e o motivo, auditado. Com a gaveta desligada, só o aviso (nada é enviado).
    /// </summary>
    public Task AbrirGavetaAvulsaAsync() => Executar(() =>
    {
        if (!_shell.Servico<ServicoGaveta>().Ligada)
        {
            throw new RegraNegocioException(ServicoGaveta.MensagemDesligada);
        }

        var operador = Sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");
        if (operador.Tem(Core.Caixa.PermissoesPdv.AbrirGavetaAvulsa))
        {
            AbrirDialogo(new DialogoAbrirGavetaViewModel(this, null));
            return Task.CompletedTask;
        }

        PedirLiberacao(Core.Caixa.PermissoesPdv.AbrirGavetaAvulsa, "Abrir a gaveta", liberacao =>
        {
            AbrirDialogo(new DialogoAbrirGavetaViewModel(this, liberacao));
            return Task.CompletedTask;
        });
        return Task.CompletedTask;
    });

    /// <summary>Gaveta aberta pelo F11 › 9: fecha o diálogo e avisa na barra.</summary>
    public void GavetaAberta()
    {
        FecharDialogo();
        MostrarMensagem("Gaveta aberta.", erro: false);
        FocoNoCodigoSolicitado?.Invoke(this, EventArgs.Empty);
    }

    /// <summary>
    /// Abre o diálogo de liberação do supervisor (PDV 31.3); concedida, executa a ação com ela. <paramref name="aoDesistir"/>
    /// roda depois de a tela fechar sem a ação: a liberação cancelada ou negada, ou a ação recusada pela regra.
    /// </summary>
    public void PedirLiberacao(string permissao, string acao, Func<LiberacaoConcedida, Task> aoLiberar, Func<Task>? aoDesistir = null)
    {
        var operador = Sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");
        DialogoLiberacaoViewModel? dialogo = null;
        var pedido = new PedidoLiberacaoViewModel(
            _shell.Servico<IAutenticadorOperador>(), _shell.Servico<IRelogio>(), operador, permissao, acao,
            async concedida =>
            {
                try
                {
                    await aoLiberar(concedida);
                }
                catch (RegraNegocioException e)
                {
                    // F3-B74: no item da importação do orçamento, a recusa (o estoque com o bloqueio, a regra do Core) deixa
                    // o item de fora com o motivo e a importação segue, sem o pedido de outra liberação por cima do próximo.
                    if (_importacao is { EmDialogo: not null })
                    {
                        await DesistirAsync();
                        await DesistirDoDialogoAsync(e.Message.TrimEnd('.'));
                        return;
                    }

                    if (Dialogo == dialogo)
                    {
                        FecharDialogo();
                    }

                    await DesistirAsync();
                    // A ação liberada pode bater em outra regra que também se libera (o peso, e depois o estoque): o pedido
                    // dela vem em seguida, em vez de só a recusa sem saída.
                    if (!PedirLiberacaoDaRecusa(e))
                    {
                        MostrarMensagem(e.Message, erro: true);
                    }
                }
            },
            async erro =>
            {
                if (_importacao is { EmDialogo: not null })
                {
                    await DesistirAsync();
                    await DesistirDoDialogoAsync(erro is null ? MotivoLiberacaoCancelada : $"{MotivoLiberacaoCancelada} ({erro.TrimEnd('.')})");
                    return;
                }

                FecharDialogo();
                await DesistirAsync();
                if (erro is not null)
                {
                    MostrarMensagem(erro, erro: true);
                }
            });
        dialogo = new DialogoLiberacaoViewModel(this, pedido);
        AbrirDialogo(dialogo);

        async Task DesistirAsync()
        {
            if (aoDesistir is null)
            {
                return;
            }

            try
            {
                await aoDesistir();
                AtualizarTela();
            }
            catch (RegraNegocioException e)
            {
                MostrarMensagem(e.Message, erro: true);
            }
        }
    }

    /// <summary>O motivo do item da importação do orçamento que ficou de fora porque a liberação não veio (F3-B74).</summary>
    public const string MotivoLiberacaoCancelada = "liberação não concedida";

    public async Task RecarregarDoBancoAsync()
    {
        if (_importacao is { } importacao)
        {
            ServicoVenda.DesistirDoItemDaImportacao(importacao);
            _importacao = null;
            _depoisDaImportacao = null;
        }

        await ServicoVenda.RecarregarAsync();
        Dialogo = null;
        AtualizarTela();
        FocoNoCodigoSolicitado?.Invoke(this, EventArgs.Empty);
    }

    public void AbrirDialogo(DialogoViewModel dialogo) => Dialogo = dialogo;

    public void FecharDialogo(int? selecionar = null, string? mensagem = null)
    {
        if (_importacao is { EmDialogo: not null })
        {
            // F3-B74: um caminho que fecha o diálogo do item da importação sem incluí-lo (a liberação negada, a do estoque
            // que pede registrar de novo): o item fica de fora com o motivo, e a importação segue.
            _ = DesistirDoDialogoAsync(mensagem?.TrimEnd('.'));
            return;
        }

        Dialogo = null;
        AtualizarTela(selecionar);
        if (mensagem is not null)
        {
            MostrarMensagem(mensagem, erro: false);
        }

        FocoNoCodigoSolicitado?.Invoke(this, EventArgs.Empty);
    }

    public void DefinirMultiplicador(decimal quantidade) => MultiplicadorPendente = quantidade;

    public void VendaFinalizada(ResultadoFinalizacao resultado)
    {
        Dialogo = null;
        VendaRecuperada = false;
        // A quantidade fixada para "o próximo item" era desta venda, não do próximo cliente.
        MultiplicadorPendente = null;
        TrocoTexto = resultado.Venda.Troco > 0m ? $"TROCO R$ {NumeroBr.Dinheiro(resultado.Venda.Troco)}" : "VENDA CONCLUÍDA";
        UltimoCupom = resultado.TextoCupom;
        AtualizarTela();
        AtualizarGaveta();
        if (resultado.Avisos.Count > 0)
        {
            MostrarMensagem(string.Join(" ", resultado.Avisos), erro: true);
        }
        else
        {
            MostrarMensagem($"Venda {resultado.Venda.NumeroExibicao} concluída. Cupom enviado à impressora.", erro: false);
        }

        FocoNoCodigoSolicitado?.Invoke(this, EventArgs.Empty);
    }

    /// <summary>Enter/duplo clique na pesquisa: inclui a linha escolhida, na embalagem dela (o fardo achado pelo DUN entra como fardo).</summary>
    public async Task IncluirDaPesquisaAsync(ProdutoPesquisado pesquisado)
    {
        ArgumentNullException.ThrowIfNull(pesquisado);
        var codigo = pesquisado.Codigo;
        var resultado = await ServicoVenda.IncluirResolvidoAsync(
            pesquisado.Resolvido, MultiplicadorPendente ?? 1m, codigo, OrigemEntradaItem.Busca, quantidadeDigitada: MultiplicadorPendente is not null);
        MultiplicadorPendente = null;
        LimparPosVenda();
        if (await AbrirProximoDialogoAsync(resultado, OrigemEntradaItem.Busca))
        {
            return;
        }

        FecharDialogo(resultado.Item?.Sequencia);
        AbrirCascosSeNecessario(resultado.Item);
    }

    /// <summary>
    /// O diálogo que a inclusão pede a seguir (o combo, o peso, os complementos, o preço ou o lote), com o que já foi
    /// escolhido (o peso digitado autorizado e a etiqueta de balança vão até a inclusão; F3-B21). Falso = nada a abrir (o
    /// item entrou ou a entrada não era de produto).
    /// </summary>
    private async Task<bool> AbrirProximoDialogoAsync(ResultadoEntrada resultado, string? origemEntrada)
    {
        var quantidade = resultado.Multiplicador ?? 1m;
        switch (resultado.Tipo)
        {
            case TipoResultadoEntrada.MontarCombo:
                AbrirDialogo(new DialogoMontarComboViewModel(this, resultado.Combo!, quantidade, resultado.Codigo, origemEntrada));
                return true;
            case TipoResultadoEntrada.InformarPeso:
                await AbrirPesoAsync(resultado.Resolvido!, resultado.Multiplicador, resultado.Codigo, origemEntrada);
                return true;
            case TipoResultadoEntrada.EscolherComplementos:
                AbrirDialogo(new DialogoComplementosViewModel(this, resultado.Resolvido!, quantidade, resultado.Codigo, origemEntrada, resultado.Peso));
                return true;
            case TipoResultadoEntrada.InformarPreco:
                await AbrirPrecoDigitadoAsync(resultado.Resolvido!, quantidade, resultado.Codigo, origemEntrada, null, resultado.Peso);
                return true;
            case TipoResultadoEntrada.EscolherLote:
                await AbrirLoteAsync(new InclusaoPendente(
                    resultado.Resolvido!, quantidade, resultado.Codigo, resultado.Etiqueta is null ? origemEntrada : OrigemEntradaItem.Etiqueta,
                    Etiqueta: resultado.Etiqueta, Peso: resultado.Peso));
                return true;
            default:
                return false;
        }
    }

    /// <summary>
    /// O peso do produto pesável (PDV 10.7; 10.10, regras 5 e 6; F3-B21, F3-B22): com a quantidade digitada
    /// (<c>0,750*código</c>, o multiplicador pendente), ela é o peso digitado e segue direto para a permissão, também com a
    /// balança; sem ela, a balança do caixa (o diálogo "Coloque o produto na balança…", que já começa a ler) ou, sem
    /// balança configurada (o padrão, D129), o diálogo "Peso (kg)".
    /// </summary>
    public async Task AbrirPesoAsync(ProdutoResolvido produto, decimal? peso, string? codigo, string? origemEntrada)
    {
        ArgumentNullException.ThrowIfNull(produto);
        if (peso is { } digitado)
        {
            await ConfirmarPesoAsync(produto, digitado, codigo, origemEntrada);
            return;
        }

        if (_shell.Servico<BalancaDoTerminal>().Configurada)
        {
            // A leitura corre sem prender a entrada: o Esc no meio dela fecha o diálogo e o próximo bipe é aceito na hora.
            var balanca = new DialogoBalancaViewModel(this, produto, codigo, origemEntrada);
            AbrirDialogo(balanca);
            balanca.Iniciar();
            return;
        }

        AbrirDialogo(new DialogoPesoViewModel(this, produto, codigo, origemEntrada));
    }

    /// <summary>
    /// A falha de comunicação da balança (PDV 10.7; 10.10, os critérios da balança serial; F3-B22) cai no peso digitado
    /// do F3-B21, com a mesma permissão: o diálogo "Peso (kg)" com o motivo no aviso.
    /// </summary>
    public void AbrirPesoDigitado(ProdutoResolvido produto, string? codigo, string? origemEntrada, string aviso) =>
        AbrirDialogo(new DialogoPesoViewModel(this, produto, codigo, origemEntrada, aviso));

    /// <summary>
    /// O peso estável da balança do caixa (PDV 10.7; F3-B22): entra sem a permissão do peso digitado, com
    /// <c>origem_entrada = 'balanca'</c> e <c>peso_digitado = false</c>; os diálogos seguintes (complementos, preço, lote)
    /// levam o peso como a quantidade.
    /// </summary>
    public async Task IncluirComBalancaAsync(ProdutoResolvido produto, decimal peso, string? codigo)
    {
        ArgumentNullException.ThrowIfNull(produto);
        var resultado = await ServicoVenda.IncluirResolvidoAsync(produto, peso, codigo, OrigemEntradaItem.Balanca, pesoDaBalanca: true);
        MultiplicadorPendente = null;
        LimparPosVenda();
        if (await AbrirProximoDialogoAsync(resultado, OrigemEntradaItem.Balanca))
        {
            return;
        }

        var item = resultado.Item;
        await ConcluirInclusaoAsync(item, item is null ? null : $"{item.Descricao} incluído: {NumeroBr.Quantidade(item.Quantidade)} {item.Unidade} (balança).");
    }

    /// <summary>
    /// O peso digitado conferido (maior que zero, até 3 casas e até 9.999,999): com <c>pdv.venda.peso_manual</c> entra sem
    /// PIN; sem ela, o supervisor libera (31.3: o PIN e o motivo de quem tem <c>pdv.supervisor</c> e a permissão), vendo o
    /// produto e o peso. Negado ou Esc, nada é incluído.
    /// </summary>
    public Task ConfirmarPesoAsync(ProdutoResolvido produto, decimal peso, string? codigo, string? origemEntrada)
    {
        ArgumentNullException.ThrowIfNull(produto);
        if (RegrasPeso.MotivoPesoInvalido(peso) is { } motivo)
        {
            throw new RegraNegocioException(motivo);
        }

        if (ServicoVenda.DigitaPeso)
        {
            return IncluirComPesoAsync(produto, peso, codigo, origemEntrada, new AutorizacaoPeso());
        }

        PedirLiberacao(Core.Caixa.PermissoesPdv.PesoManual, RegrasPeso.TextoLiberacao(produto.Produto.Descricao, peso), concedida =>
        {
            var liberacao = new Liberacao(concedida.Supervisor.Id, concedida.Supervisor.LimiteDescontoPct, concedida.Motivo,
                concedida.ConcedidaEm, concedida.Supervisor.Master);
            return IncluirComPesoAsync(produto, peso, codigo, origemEntrada, new AutorizacaoPeso(liberacao), $" Liberado por {concedida.Supervisor.Nome}.");
        });
        return Task.CompletedTask;
    }

    private async Task IncluirComPesoAsync(
        ProdutoResolvido produto, decimal peso, string? codigo, string? origemEntrada, AutorizacaoPeso autorizacao, string complemento = "")
    {
        var resultado = await ServicoVenda.IncluirResolvidoAsync(produto, peso, codigo, origemEntrada, peso: autorizacao);
        MultiplicadorPendente = null;
        LimparPosVenda();
        if (await AbrirProximoDialogoAsync(resultado, origemEntrada))
        {
            return;
        }

        var item = resultado.Item;
        await ConcluirInclusaoAsync(
            item, item is null ? null : $"{item.Descricao} incluído: {NumeroBr.Quantidade(item.Quantidade)} {item.Unidade} (peso digitado).{complemento}");
    }

    /// <summary>
    /// Aumentar a linha do pesável sem <c>pdv.venda.peso_manual</c> (o <c>F3</c> e a janela do item; 10.10, regra 6;
    /// F3-B21): o supervisor libera e a alteração é refeita com a liberação (a linha <c>peso_manual</c> e a auditoria).
    /// </summary>
    public void PedirLiberacaoPeso(PesoExigeLiberacaoException e)
    {
        ArgumentNullException.ThrowIfNull(e);
        AtualizarTela();
        PedirLiberacao(Core.Caixa.PermissoesPdv.PesoManual, e.Acao, async concedida =>
        {
            var liberacao = new Liberacao(concedida.Supervisor.Id, concedida.Supervisor.LimiteDescontoPct, concedida.Motivo,
                concedida.ConcedidaEm, concedida.Supervisor.Master);
            await ServicoVenda.AlterarQuantidadeAsync(e.Sequencia, e.Quantidade, pesoDigitado: new AutorizacaoPeso(liberacao));
            FecharDialogo(e.Sequencia, $"Peso do item {e.Sequencia} alterado com liberação de {concedida.Supervisor.Nome}.");
            AbrirCascosSeNecessario(ServicoVenda.Atual?.ObterItem(e.Sequencia));
        });
    }

    /// <summary>Enter na última posição do Montar combo: inclui o combo com as escolhas (10.9.1).</summary>
    public async Task IncluirComboAsync(ComboResolvido combo, IReadOnlyList<int> escolhas, decimal quantidade, string? codigo, string? origemEntrada)
    {
        var linhas = await ServicoVenda.IncluirComboAsync(combo, escolhas, quantidade, codigo, origemEntrada);
        MultiplicadorPendente = null;
        LimparPosVenda();
        await ConcluirInclusaoAsync(linhas[0], $"{combo.Kit.Descricao} incluído.", cascos: false);
    }

    /// <summary>Enter no último grupo do diálogo dos complementos: inclui o item com as opções escolhidas (PDV 10.2; F3-B15).</summary>
    public async Task IncluirComComplementosAsync(
        ProdutoResolvido produto, decimal quantidade, string? codigo, string? origemEntrada, IReadOnlyCollection<Guid> complementos,
        AutorizacaoPeso? peso = null)
    {
        // O com complementos que pede preço (PDV 10.4; F3-B16): o diálogo do preço vem depois do dos complementos (os dois
        // abrem pelo mesmo portão, o recurso da onda), e a inclusão leva as opções e o preço juntos. O item do orçamento
        // válido da importação (F3-B74) não abre: o preço é o do orçamento, com o adicional das opções por cima.
        if (ServicoVenda.PedePrecoNaInclusao(produto.Produto, produto.Fator * quantidade))
        {
            await AbrirPrecoDigitadoAsync(produto, quantidade, codigo, origemEntrada, complementos, peso);
            return;
        }

        // O com complementos que pede o lote (PDV 10.8; F3-B20): a lista vem por último, com a escolha dos complementos.
        if (await ServicoVenda.PedeLoteAsync(produto.Produto))
        {
            await AbrirLoteAsync(new InclusaoPendente(produto, quantidade, codigo, origemEntrada, complementos, Peso: peso));
            return;
        }

        var item = await ServicoVenda.IncluirAsync(produto, quantidade, codigo, origemEntrada, complementos: complementos, pesoDigitado: peso);
        MultiplicadorPendente = null;
        LimparPosVenda();
        await ConcluirInclusaoAsync(item, $"{item.Descricao} incluído com {complementos.Count} complemento(s).");
    }

    /// <summary>
    /// A lista dos lotes do produto com "Solicita Lote PDV" (PDV 10.8; F3-B20), com o que os diálogos anteriores escolheram.
    /// </summary>
    public async Task AbrirLoteAsync(InclusaoPendente pendente)
    {
        ArgumentNullException.ThrowIfNull(pendente);
        var lista = await ServicoVenda.LotesDoProdutoAsync(pendente.Produto.Produto.Id);
        AbrirDialogo(new DialogoLoteViewModel(this, pendente, lista));
    }

    /// <summary>
    /// Enter na lista dos lotes (PDV 10.8; 10.10, regra 10; F3-B20): o lote vencido pede o motivo a quem tem
    /// <c>pdv.venda.vender_vencido</c>, ou a liberação (PIN e motivo) de quem tem <c>pdv.supervisor</c> e ela; o resto entra
    /// direto. Negado ou Esc, nada é incluído.
    /// </summary>
    public Task IncluirComLoteAsync(InclusaoPendente pendente, LoteItem lote, LoteCaixa? daLista)
    {
        ArgumentNullException.ThrowIfNull(pendente);
        ArgumentNullException.ThrowIfNull(lote);
        // O vencido é decidido agora, não pelo "hoje" de quando a lista abriu: na virada da meia-noite com a lista aberta, o
        // Core recusaria o lote sem a liberação, e cada Enter repetiria o erro.
        if (!ServicoVenda.LoteVencido(lote))
        {
            return IncluirPendenteAsync(pendente, lote, daLista, null);
        }

        var titulo = $"{lote.Texto} VENCIDO ─ {pendente.Produto.Produto.Descricao}";
        if (ServicoVenda.VendeVencido)
        {
            AbrirDialogo(new DialogoMotivoVencidoViewModel(this, titulo,
                motivo => IncluirPendenteAsync(pendente, lote, daLista, new AutorizacaoVencido(motivo))));
            return Task.CompletedTask;
        }

        PedirLiberacao(Core.Caixa.PermissoesPdv.VenderVencido, titulo, concedida =>
        {
            var liberacao = new Liberacao(concedida.Supervisor.Id, concedida.Supervisor.LimiteDescontoPct, concedida.Motivo,
                concedida.ConcedidaEm, concedida.Supervisor.Master);
            return IncluirPendenteAsync(pendente, lote, daLista, new AutorizacaoVencido(concedida.Motivo, liberacao),
                $" Liberado por {concedida.Supervisor.Nome}.");
        });
        return Task.CompletedTask;
    }

    private async Task IncluirPendenteAsync(
        InclusaoPendente p, LoteItem lote, LoteCaixa? daLista, AutorizacaoVencido? autorizacao, string complemento = "")
    {
        var item = await ServicoVenda.IncluirAsync(
            p.Produto, p.Quantidade, p.Codigo, p.OrigemEntrada, complementos: p.Complementos, precoDigitado: p.Preco, lote: lote,
            loteDaLista: daLista, autorizacaoVencido: autorizacao, etiqueta: p.Etiqueta, pesoDigitado: p.Peso);
        MultiplicadorPendente = null;
        LimparPosVenda();
        await ConcluirInclusaoAsync(item, $"{item.Descricao} incluído: {lote.Texto}.{complemento}");
    }

    /// <summary>
    /// <c>Ctrl+T</c> Troca e devolução (PDV 23; F3-B47): só com o caixa livre e o <c>troca.registrada</c> anunciado (fora
    /// disso a tecla bipa, <see cref="AcaoLigada"/>). Um crédito de troca imediata anterior sem uso sai impresso antes.
    /// </summary>
    [RelayCommand]
    private Task Troca() => Executar(async () =>
    {
        if (Dialogo is not null)
        {
            return;
        }

        if (!_recursoTroca)
        {
            _atalhos.Bipe();
            throw new RegraNegocioException(MensagemAcaoIndisponivel);
        }

        if (ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException(ServicoVenda.MensagemTrocaComVendaAberta);
        }

        if (await ServicoVenda.ImprimirCreditoPendenteAsync(null) is { } aviso)
        {
            MostrarMensagem(aviso, erro: true);
        }

        AbrirDialogo(new DialogoTrocaViewModel(this));
    });

    /// <summary>
    /// <c>Ctrl+Shift+T</c> Cupom de troca (PDV 19.3; F3-B49; D95): o da última venda paga desta sessão, logo depois dela;
    /// sem preços, com o código <c>CT…</c> que o Ctrl+T lê; sem <c>pdv.documento.reimprimir</c>, a liberação do supervisor.
    /// Só com o <c>troca.registrada</c> anunciado (fora disso a tecla bipa, <see cref="AcaoLigada"/>). Não mexe na venda em
    /// andamento.
    /// </summary>
    [RelayCommand]
    private Task CupomTroca() => Executar(async () =>
    {
        if (Dialogo is not null)
        {
            return;
        }

        if (!_recursoTroca)
        {
            _atalhos.Bipe();
            throw new RegraNegocioException(MensagemAcaoIndisponivel);
        }

        var operador = Sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");
        if (operador.Tem(PermissoesPdv.Reimprimir))
        {
            await CupomTrocaAsync(null);
            return;
        }

        PedirLiberacao(PermissoesPdv.Reimprimir, "Cupom de troca da última venda", CupomTrocaAsync);
    });

    private async Task CupomTrocaAsync(LiberacaoConcedida? liberacao)
    {
        var (texto, aviso) = await ServicoVenda.ImprimirCupomTrocaAsync(null, liberacao);
        if (liberacao is not null && Dialogo is DialogoLiberacaoViewModel)
        {
            // O pedido do supervisor atendido sai da tela (o callback da liberação não fecha o diálogo sozinho).
            FecharDialogo();
        }

        MostrarCupom(texto);
        MostrarMensagem(aviso ?? "Cupom de troca da última venda impresso.", erro: aviso is not null);
    }

    /// <summary>A gestão de vendas (F12) oferece o cupom de troca da venda escolhida (F3-B49): o mesmo portão do Ctrl+Shift+T.</summary>
    public bool CupomTrocaDisponivel => _recursoTroca;

    /// <summary>
    /// <c>Alt+V</c> Produtos vencidos (PDV 27.3; F3-B20): os lotes da loja com os filtros; só com o recurso da onda (fora
    /// disso a tecla bipa, <see cref="AcaoLigada"/>). Não mexe na venda.
    /// </summary>
    [RelayCommand]
    private Task ProdutosVencidos() => Executar(async () =>
    {
        if (Dialogo is not null)
        {
            return;
        }

        if (!_recursoOnda)
        {
            _atalhos.Bipe();
            throw new RegraNegocioException(MensagemAcaoIndisponivel);
        }

        AbrirDialogo(new DialogoProdutosVencidosViewModel(this, await ServicoVenda.LotesDaLojaAsync()));
    });

    /// <summary>
    /// <c>Ctrl+L</c> Consulta de preço (PDV 27.1; F3-B26): só com o recurso da onda (fora disso a tecla bipa,
    /// <see cref="AcaoLigada"/>). Não mexe na venda; o <c>Ins</c> da consulta inclui o produto consultado
    /// (<see cref="IncluirDaConsultaAsync"/>).
    /// </summary>
    [RelayCommand]
    private Task ConsultaPreco() => Executar(() =>
    {
        if (Dialogo is not null)
        {
            return Task.CompletedTask;
        }

        if (!_recursoOnda)
        {
            _atalhos.Bipe();
            throw new RegraNegocioException(MensagemAcaoIndisponivel);
        }

        ConsultaPrecoViewModel? consulta = null;
        consulta = new ConsultaPrecoViewModel(_shell.Servico<ServicoConsultaPrecos>(), () =>
        {
            consulta?.Dispose();
            FecharDialogo();
        }, IncluirDaConsultaAsync);
        AbrirDialogo(new DialogoConsultaViewModel(this, consulta, consulta.Titulo));
        return Task.CompletedTask;
    });

    /// <summary>
    /// <c>Ins</c> na consulta de preço (PDV 27.1): fecha a consulta e inclui o código consultado como se digitado no campo
    /// (o multiplicador pendente vale; os diálogos da inclusão — complementos, preço, lote, peso — abrem como no bipe).
    /// </summary>
    private async Task IncluirDaConsultaAsync(string codigo)
    {
        if (Dialogo is DialogoConsultaViewModel { Conteudo: IDisposable conteudo })
        {
            conteudo.Dispose();
        }

        FecharDialogo();
        CodigoEntrada = codigo;
        await ProcessarEntradaCommand.ExecuteAsync(null);
    }

    /// <summary>
    /// <c>Ctrl+P</c> Tabela de preços (PDV 27.2; F3-B26; D100): a lista filtrável da loja, impressa pela fila; só com o
    /// recurso da onda (fora disso a tecla bipa, <see cref="AcaoLigada"/>). Não mexe na venda.
    /// </summary>
    [RelayCommand]
    private Task TabelaPrecos() => Executar(async () =>
    {
        if (Dialogo is not null)
        {
            return;
        }

        if (!_recursoOnda)
        {
            _atalhos.Bipe();
            throw new RegraNegocioException(MensagemAcaoIndisponivel);
        }

        var tabela = new TabelaPrecosViewModel(_shell.Servico<ServicoConsultaPrecos>(), () => FecharDialogo());
        AbrirDialogo(new DialogoConsultaViewModel(this, tabela, tabela.Titulo));
        await tabela.CarregarAsync();
    });

    /// <summary>O diálogo do preço do genérico e do "Solicita preço PDV" (PDV 10.4; F3-B16), com o limite da loja.</summary>
    private async Task AbrirPrecoDigitadoAsync(
        ProdutoResolvido produto, decimal quantidade, string? codigo, string? origemEntrada, IReadOnlyCollection<Guid>? complementos,
        AutorizacaoPeso? peso = null)
    {
        var limite = await ServicoVenda.LimitePrecoDigitadoAsync();
        AbrirDialogo(new DialogoPrecoDigitadoViewModel(this, produto, quantidade, codigo, origemEntrada, complementos, limite, peso));
    }

    /// <summary>Enter no diálogo do preço digitado: inclui o item com o preço (e as opções dos complementos, se houver).</summary>
    public async Task IncluirComPrecoAsync(
        ProdutoResolvido produto, decimal quantidade, string? codigo, string? origemEntrada, IReadOnlyCollection<Guid>? complementos,
        PrecoDigitado preco, AutorizacaoPeso? peso = null)
    {
        // O que pede o preço e o lote (PDV 10.4, 10.8; F3-B20): a lista dos lotes depois do preço, com ele.
        if (await ServicoVenda.PedeLoteAsync(produto.Produto))
        {
            await AbrirLoteAsync(new InclusaoPendente(produto, quantidade, codigo, origemEntrada, complementos, preco, Peso: peso));
            return;
        }

        var item = await ServicoVenda.IncluirAsync(
            produto, quantidade, codigo, origemEntrada, complementos: complementos, precoDigitado: preco, pesoDigitado: peso);
        MultiplicadorPendente = null;
        LimparPosVenda();
        await ConcluirInclusaoAsync(item, $"{item.Descricao} incluído por R$ {NumeroBr.Preco(item.PrecoUnitario)}.");
    }

    /// <summary>
    /// O fim da inclusão de um diálogo (o peso, os complementos, o preço, o lote, o combo): fecha com a mensagem e pergunta
    /// os "Cascos trazidos" (10.12). Com a importação do orçamento em curso (F3-B74), a linha entra nela e o diálogo do
    /// próximo item abre (os cascos ficam para o fim, na ordem do orçamento).
    /// </summary>
    private async Task ConcluirInclusaoAsync(ItemVenda? item, string? mensagem, bool cascos = true)
    {
        if (_importacao is { EmDialogo: not null } importacao)
        {
            ServicoVenda.ConcluirItemDaImportacao(importacao, item);
            Dialogo = null;
            await SeguirImportacaoAsync();
            return;
        }

        FecharDialogo(item?.Sequencia, mensagem);
        if (cascos)
        {
            AbrirCascosSeNecessario(item);
        }
    }

    /// <summary>Produto cheio retornável incluído ou alterado: pergunta os cascos trazidos (10.12). Devolve se abriu.</summary>
    public bool AbrirCascosSeNecessario(ItemVenda? item)
    {
        if (item is null || !ServicoVenda.ExigeCascos(item))
        {
            return false;
        }

        AbrirDialogo(new DialogoCascosViewModel(this, item.Sequencia));
        return true;
    }

    public async Task RemoverDescontoItemAsync(int sequencia)
    {
        await Executar(async () =>
        {
            await ServicoVenda.RemoverDescontoItemAsync(sequencia);
            FecharDialogo(sequencia, $"Desconto do item {sequencia} removido.");
        });
    }

    /// <summary>
    /// F6 › 4 (PDV 12.2): tira o desconto no total do operador e o acréscimo no total (F3-B16), o que houver; os dois
    /// juntos num commit só.
    /// </summary>
    public async Task RemoverDescontoTotalAsync()
    {
        await Executar(async () =>
        {
            var venda = ServicoVenda.Atual;
            var temAcrescimo = venda is { AcrescimoTotal: > 0m };
            var temDesconto = venda is not null && venda.DescontoTotal - venda.DescontoCascos > 0m;
            if (temAcrescimo)
            {
                await ServicoVenda.RemoverAcrescimoTotalAsync(removerDesconto: temDesconto);
                FecharDialogo(mensagem: temDesconto ? "Desconto e acréscimo no total removidos." : "Acréscimo no total removido.");
                return;
            }

            await ServicoVenda.RemoverDescontoTotalAsync();
            FecharDialogo(mensagem: "Desconto no total removido.");
        });
    }

    /// <summary>
    /// F6 › 3 Acréscimo no total (PDV 12.2; F3-B16): com <c>pdv.venda.acrescimo</c> (no perfil do operador) abre o valor;
    /// sem ela, o supervisor libera antes e a liberação vai com o acréscimo.
    /// </summary>
    public void AbrirAcrescimo()
    {
        if (Sessao.Operador?.Tem(Core.Caixa.PermissoesPdv.Acrescimo) == true)
        {
            AbrirDialogo(new DialogoValorAcrescimoViewModel(this, null));
            return;
        }

        PedirLiberacao(Core.Caixa.PermissoesPdv.Acrescimo, "Acréscimo no total (sem a permissão de acréscimo)", concedida =>
        {
            AbrirDialogo(new DialogoValorAcrescimoViewModel(this, concedida));
            return Task.CompletedTask;
        });
    }

    /// <summary>Aplica o acréscimo no total e fecha o diálogo com o valor aplicado.</summary>
    public async Task AplicarAcrescimoAsync(Desconto acrescimo, LiberacaoConcedida? liberacao)
    {
        var valor = await ServicoVenda.AcrescimoAsync(acrescimo, liberacao);
        FecharDialogo(mensagem: liberacao is null
            ? $"Acréscimo de R$ {NumeroBr.Dinheiro(valor)} aplicado."
            : $"Acréscimo de R$ {NumeroBr.Dinheiro(valor)} aplicado com liberação de {liberacao.Supervisor.Nome}.");
    }

    /// <summary>
    /// <c>Ctrl+F6</c> Alterar preço (PDV 10.5; F3-B16) com o item selecionado: só com <c>pdv.altera_preco_pdv</c> ligada e o
    /// recurso da onda (fora disso a tecla bipa, <see cref="AcaoLigada"/>).
    /// </summary>
    [RelayCommand]
    private Task AlterarPreco() => Executar(async () =>
    {
        if (Dialogo is not null)
        {
            return;
        }

        if (!ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException("Não há venda em andamento.");
        }

        if (ItemSelecionado is not { Cancelado: false } linha)
        {
            throw new RegraNegocioException("Selecione um item não cancelado (setas ↑/↓) para alterar o preço.");
        }

        if (linha.Item.EhKit)
        {
            throw new RegraNegocioException("Item de combo: o preço é o do combo (cancele e inclua de novo).");
        }

        var limite = await ServicoVenda.LimitePrecoDigitadoAsync();
        AbrirDialogo(new DialogoAlterarPrecoViewModel(this, linha, limite));
    });

    /// <summary>
    /// Enter no diálogo do <c>Ctrl+F6</c>: aplica o preço; a redução acima do limite do operador (12.3) ou o operador sem
    /// <c>pdv.venda.alterar_preco</c> pedem o supervisor (PIN, motivo e o limite dele), e a liberação entra em
    /// <c>liberacoes</c> da venda (<c>alterar_preco</c>).
    /// </summary>
    public async Task AplicarAlterarPrecoAsync(int sequencia, decimal preco, Action<string> aoAplicar)
    {
        ArgumentNullException.ThrowIfNull(aoAplicar);
        var resultado = await ServicoVenda.AlterarPrecoAsync(sequencia, preco);
        if (resultado.Situacao == SituacaoDesconto.ExigeLiberacao)
        {
            var permissao = Core.Caixa.PermissoesPdv.AlterarPreco;
            var pedido = resultado.PercentualPedido;
            var porque = Sessao.Operador?.Tem(permissao) == true
                ? $"redução de {NumeroBr.Percentual(pedido)}%, seu limite: {NumeroBr.Percentual(Sessao.Operador.LimiteDescontoEfetivoPct)}%"
                : "sem a permissão de alterar preço";
            PedirLiberacao(
                permissao,
                $"Preço do item {sequencia} para R$ {NumeroBr.Preco(preco)} ({porque})",
                async concedida =>
                {
                    var liberacao = new Liberacao(concedida.Supervisor.Id, concedida.Supervisor.LimiteDescontoPct, concedida.Motivo,
                        concedida.ConcedidaEm, concedida.Supervisor.Master);
                    var liberado = await ServicoVenda.AlterarPrecoAsync(sequencia, preco, liberacao);
                    if (!liberado.Aplicado)
                    {
                        throw new RegraNegocioException(
                            $"A redução de {NumeroBr.Percentual(pedido)}% excede também o limite do supervisor ({NumeroBr.Percentual(liberacao.LimiteEfetivoPct)}%).");
                    }

                    aoAplicar($"Preço do item {sequencia} alterado para R$ {NumeroBr.Preco(preco)} com liberação de {concedida.Supervisor.Nome}.");
                });
            return;
        }

        if (!resultado.Aplicado)
        {
            throw new RegraNegocioException($"Preço do item {sequencia} não alterado.");
        }

        aoAplicar($"Preço do item {sequencia} alterado para R$ {NumeroBr.Preco(preco)}.");
    }

    /// <summary>
    /// <c>F8</c> Tipo de preço (PDV 11.2; F3-B17; F3-Q2): alterna a venda em andamento entre Varejo e Atacado e recalcula
    /// os itens (o preço manual, o combo e os adicionais ficam). O Atacado sem <c>pdv.venda.tipo_preco_atacado</c> pede o
    /// supervisor (PIN e motivo; a liberação <c>tipo_preco</c> vai com a venda); a volta ao Varejo não pede nada. O Atacado
    /// só com o recurso da onda (fora disso a tecla bipa, <see cref="AcaoLigada"/>); a volta ao Varejo, mesmo sem ele.
    /// </summary>
    [RelayCommand]
    private Task AlternarTipoPreco() => Executar(async () =>
    {
        if (Dialogo is not null)
        {
            return;
        }

        if (ServicoVenda.Atual is not { Aberta: true } venda)
        {
            throw new RegraNegocioException("Inclua o primeiro item: o tipo de preço vale para a venda em andamento.");
        }

        var novo = venda.TipoPreco == TipoPrecoVenda.Atacado ? TipoPrecoVenda.Varejo : TipoPrecoVenda.Atacado;
        if (novo == TipoPrecoVenda.Atacado && !_recursoOnda)
        {
            // O botão da barra montada antes da volta ao Varejo sem o recurso: o Atacado continua fechado (AcaoLigada).
            _atalhos.Bipe();
            AtualizarTela();
            throw new RegraNegocioException(MensagemAcaoIndisponivel);
        }

        var resultado = await ServicoVenda.AlterarTipoPrecoAsync(novo);
        if (resultado.Situacao == SituacaoDesconto.ExigeLiberacao)
        {
            PedirLiberacao(
                Core.Caixa.PermissoesPdv.TipoPrecoAtacado,
                "Tipo de preço ATACADO na venda (sem a permissão de atacado)",
                async concedida =>
                {
                    var liberacao = new Liberacao(concedida.Supervisor.Id, concedida.Supervisor.LimiteDescontoPct, concedida.Motivo,
                        concedida.ConcedidaEm, concedida.Supervisor.Master);
                    var liberado = await ServicoVenda.AlterarTipoPrecoAsync(novo, liberacao);
                    FecharDialogo(mensagem: MensagemTipoPreco(liberado) + $" Liberado por {concedida.Supervisor.Nome}.");
                });
            return;
        }

        AtualizarTela();
        MostrarMensagem(MensagemTipoPreco(resultado), erro: false);
    });

    /// <summary>
    /// <c>Alt+G</c> Gelada (PDV 11.4; F3-B18): liga ou desliga o gelado no item selecionado, somando ao preço o acréscimo da
    /// loja por unidade (gelado e natural ficam em linhas separadas). Só com o recurso da onda (fora disso a tecla bipa,
    /// <see cref="AcaoLigada"/>); desfazer, mesmo sem ele.
    /// </summary>
    [RelayCommand]
    private Task AlternarGelado() => Executar(async () =>
    {
        if (Dialogo is not null)
        {
            return;
        }

        if (!ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException("Não há venda em andamento.");
        }

        if (ItemSelecionado is not { Cancelado: false } linha)
        {
            throw new RegraNegocioException("Selecione um item não cancelado (setas ↑/↓) para marcar o gelado.");
        }

        if (!linha.Item.Gelado && !_recursoOnda)
        {
            _atalhos.Bipe();
            AtualizarTela();
            throw new RegraNegocioException(MensagemAcaoIndisponivel);
        }

        var r = await ServicoVenda.AlternarGeladoAsync(linha.Sequencia);
        AtualizarTela(r.Sequencia);
        MostrarMensagem(r.Gelado
            ? $"Item {r.Sequencia} GELADO (+R$ {NumeroBr.Preco(r.AcrescimoUnitario)} por unidade): total de R$ {NumeroBr.Dinheiro(r.TotalAntes)} para R$ {NumeroBr.Dinheiro(r.TotalDepois)}."
            : $"Item {r.Sequencia} natural (sem o gelado): total de R$ {NumeroBr.Dinheiro(r.TotalAntes)} para R$ {NumeroBr.Dinheiro(r.TotalDepois)}.",
            erro: false);
    });

    /// <summary>"Preço ATACADO: 2 itens recalculados, total de R$ 38,39 para R$ 35,09."</summary>
    private static string MensagemTipoPreco(ResultadoTipoPreco r) =>
        $"Preço {TipoPrecoVenda.Rotulo(r.Tipo).ToUpperInvariant()}: "
        + (r.LinhasAlteradas == 1 ? "1 item recalculado" : $"{r.LinhasAlteradas} itens recalculados")
        + $", total de R$ {NumeroBr.Dinheiro(r.TotalAntes)} para R$ {NumeroBr.Dinheiro(r.TotalDepois)}.";

    // ---------------------------------------------------------------- orçamento (PDV 24.1; F3-B63)

    /// <summary>
    /// <c>F9</c> Pedidos/Orçamentos › Importar (PDV 24.1; F3-B63): o número ou a lista dos abertos da loja. Só com a chave da
    /// loja e o recurso da onda (fora disso a tecla bipa, <see cref="AcaoLigada"/>). Com a venda aberta, o Ctrl+S salva a
    /// venda como orçamento (PDV 24.2; F3-B73) e o Ctrl+P imprime o escolhido na lista.
    /// </summary>
    [RelayCommand]
    private Task Orcamento() => Executar(async () =>
    {
        if (Dialogo is not null)
        {
            return;
        }

        var naVenda = ServicoVenda.Atual is { Aberta: true, Orcamento: { } vinculo } ? vinculo.Codigo : null;
        if (!_orcamentoDisponivel && naVenda is null)
        {
            _atalhos.Bipe();
            throw new RegraNegocioException(MensagemAcaoIndisponivel);
        }

        var abertos = naVenda is null ? await ServicoVenda.OrcamentosAbertosAsync() : [];
        AbrirDialogo(new DialogoOrcamentoViewModel(this, abertos, naVenda, null));
    });

    /// <summary>
    /// F9 › Ctrl+S › Enter (PDV 24.2; F3-B73): salva a venda como orçamento; a venda sai da tela (encerrada sem venda) e a
    /// mensagem diz o número (e o aviso da impressora) ou o "número pendente", com os avisos do que se perdeu. A espera do
    /// número leva até 8 s: o diálogo trava o Esc nela, e o fim só limpa a tela se o <paramref name="dialogo"/> ainda é o
    /// aberto (nada da venda seguinte, o multiplicador ou um diálogo dela, é desfeito; só a mensagem aparece).
    /// </summary>
    public async Task SalvarComoOrcamentoAsync(DadosNovoOrcamento dados, DialogoViewModel? dialogo = null)
    {
        var salvo = await ServicoVenda.SalvarComoOrcamentoAsync(dados);
        if (dialogo is null || ReferenceEquals(Dialogo, dialogo))
        {
            VendaRecuperada = false;
            MultiplicadorPendente = null;
            FecharDialogo(mensagem: salvo.Mensagem);
        }
        else
        {
            Mensagem = salvo.Mensagem;
        }

        _shell.AoMudarSituacao(_sync.Situacao);
    }

    /// <summary>
    /// Importa o orçamento do diálogo (ou da pergunta do início), fecha com o aviso, pergunta os "Cascos trazidos" de cada
    /// retornável que entrou (PDV 10.12, na ordem do orçamento) e só então segue com o <paramref name="depois"/>.
    /// </summary>
    public async Task ImportarOrcamentoAsync(string codigo, Func<Task>? depois)
    {
        var importado = await ServicoVenda.ImportarOrcamentoAsync(codigo);
        LimparPosVenda();
        await MostrarOrcamentoImportadoAsync(importado, depois is null ? null : () => ContinuarAposVendedorAsync(depois));
    }

    /// <summary>A importação do orçamento com diálogos em curso (F3-B74; README › decisão 145); nula fora dela.</summary>
    private ImportacaoOrcamento? _importacao;

    /// <summary>O que roda depois dos "Cascos trazidos" do orçamento importado com diálogos (o vendedor e a venda seguem).</summary>
    private Func<Task>? _depoisDaImportacao;

    /// <summary>
    /// O orçamento importado na tela: tudo já entrou, a mensagem e os "Cascos trazidos"; com itens que pedem diálogo
    /// (F3-B74; PDV 24.1; README › decisão 145), o diálogo de cada um, um por vez na ordem do orçamento, e só no fim a
    /// mensagem e os cascos.
    /// </summary>
    private async Task MostrarOrcamentoImportadoAsync(OrcamentoImportado importado, Func<Task>? depois)
    {
        if (importado.Importacao is { } importacao)
        {
            _importacao = importacao;
            _depoisDaImportacao = depois;
            Dialogo = null;
            await SeguirImportacaoAsync();
            return;
        }

        FecharDialogo(mensagem: MensagemOrcamentoImportado(importado));
        await AbrirCascosDoOrcamentoAsync(importado, depois);
    }

    /// <summary>
    /// O próximo item da importação com diálogos: os que entram direto entram, e o próximo que pede diálogo abre o da
    /// leitura normal (o título é o dele; a linha de status diz que é do orçamento). No fim da fila, a mensagem da
    /// importação e os "Cascos trazidos" de cada retornável que entrou, na ordem do orçamento; sem nenhum item do orçamento
    /// na venda, a recusa (a venda sai do orçamento e a reserva é solta).
    /// </summary>
    private async Task SeguirImportacaoAsync()
    {
        if (_importacao is not { } importacao)
        {
            return;
        }

        AtualizarTela();
        while (await ServicoVenda.SeguirImportacaoAsync(importacao) is { } resultado)
        {
            MostrarMensagem($"Orçamento {importacao.Codigo}: {importacao.EmDialogo?.Descricao} pede a escolha (Esc deixa o item de fora).", erro: false);
            try
            {
                if (await AbrirProximoDialogoAsync(resultado, null))
                {
                    return;
                }

                ServicoVenda.DesistirDoItemDaImportacao(importacao);
            }
            catch (RegraNegocioException e)
            {
                ServicoVenda.DesistirDoItemDaImportacao(importacao, e.Message.TrimEnd('.'));
            }
        }

        var depois = _depoisDaImportacao;
        _importacao = null;
        _depoisDaImportacao = null;
        OrcamentoImportado final;
        try
        {
            final = await ServicoVenda.ConcluirImportacaoAsync(importacao);
        }
        catch (RegraNegocioException e)
        {
            FecharDialogo();
            MostrarMensagem(e.Message, erro: true);
            return;
        }

        LimparPosVenda();
        FecharDialogo(mensagem: MensagemOrcamentoImportado(final));
        await AbrirCascosDoOrcamentoAsync(final, depois);
    }

    /// <summary>
    /// O Esc num diálogo (o <see cref="DialogoViewModel"/> sem outro destino): fecha. No diálogo de um item da importação
    /// do orçamento (F3-B74), o item fica de fora com o aviso (<paramref name="motivo"/>, ou "diálogo cancelado") e o
    /// próximo segue.
    /// </summary>
    public async Task DesistirDoDialogoAsync(string? motivo = null)
    {
        if (_importacao is not { EmDialogo: not null } importacao)
        {
            FecharDialogo();
            return;
        }

        try
        {
            ServicoVenda.DesistirDoItemDaImportacao(importacao, motivo ?? ServicoVenda.MotivoDialogoCancelado);
            Dialogo = null;
            await SeguirImportacaoAsync();
        }
        catch (RegraNegocioException e)
        {
            MostrarMensagem(e.Message, erro: true);
        }
    }

    /// <summary>
    /// Os "Cascos trazidos" das linhas do orçamento importado, uma de cada vez (o diálogo de cada uma abre o da seguinte);
    /// no fim, a mensagem da importação volta (o aviso de sem internet, vencido ou itens de fora não se perde) e roda o
    /// <paramref name="depois"/>.
    /// </summary>
    private Task AbrirCascosDoOrcamentoAsync(OrcamentoImportado importado, Func<Task>? depois)
    {
        var mensagem = MensagemOrcamentoImportado(importado);
        var abriu = false;
        Task Pendentes(int indice)
        {
            for (var i = indice; i < importado.Sequencias.Count; i++)
            {
                if (ServicoVenda.Atual?.Itens.FirstOrDefault(x => x.Sequencia == importado.Sequencias[i]) is { Cancelado: false } item
                    && ServicoVenda.ExigeCascos(item))
                {
                    abriu = true;
                    var seguinte = i + 1;
                    AbrirDialogo(new DialogoCascosViewModel(this, item.Sequencia, () => Pendentes(seguinte)));
                    return Task.CompletedTask;
                }
            }

            if (abriu)
            {
                MostrarMensagem(mensagem, erro: false);
            }

            return depois?.Invoke() ?? Task.CompletedTask;
        }

        return Pendentes(0);
    }

    /// <summary>
    /// Tira o orçamento da venda (F9 › Ctrl+Del): as linhas dele saem canceladas (com os cascos e o comodato delas) e a
    /// reserva é solta. É um cancelamento de item (PDV 13.1): sem poder cancelar item sozinho, o supervisor com
    /// <c>pdv.venda.cancelar_item</c> libera.
    /// </summary>
    public async Task RemoverOrcamentoAsync()
    {
        if (!await ServicoVenda.CancelarItemExigeLiberacaoAsync())
        {
            await ServicoVenda.RemoverOrcamentoAsync();
            FecharDialogo(mensagem: MensagemOrcamentoRetirado);
            return;
        }

        var codigo = ServicoVenda.Atual?.Orcamento?.Codigo ?? "da venda";
        PedirLiberacao(Core.Caixa.PermissoesPdv.CancelarItem, $"Tirar o orçamento {codigo} da venda (os itens dele saem cancelados)", async concedida =>
        {
            await ServicoVenda.RemoverOrcamentoAsync(concedida);
            FecharDialogo(mensagem: $"{MensagemOrcamentoRetirado} Liberado por {concedida.Supervisor.Nome}.");
        });
    }

    public const string MensagemOrcamentoRetirado = "Orçamento retirado da venda: os itens dele foram cancelados.";

    /// <summary>
    /// A pergunta "Nº do orçamento" antes do primeiro item (PDV 24.1): com as duas chaves, o recurso e a permissão, abre o
    /// diálogo e devolve <c>true</c>; o <paramref name="depois"/> (o código lido) roda depois da importação ou do "sem orçamento".
    /// </summary>
    private async Task<bool> PerguntarOrcamentoAntesDoItemAsync(string texto, Func<Task> depois)
    {
        if (ServicoVenda.EhCodigoOrcamento(texto) || !await ServicoVenda.PerguntaOrcamentoNoInicioAsync())
        {
            return false;
        }

        AbrirDialogo(new DialogoOrcamentoViewModel(this, [], null, depois));
        return true;
    }

    [RelayCommand]
    private Task ProcessarEntrada() => Executar(async () =>
    {
        var texto = CodigoEntrada;
        // PDV 24.1 (F3-B63): com "Solicita o número do orçamento", a venda começa pela pergunta; o código lido fica guardado
        // (e ainda passa pela escolha do vendedor, se a loja a força).
        if (!string.IsNullOrWhiteSpace(texto) && await PerguntarOrcamentoAntesDoItemAsync(texto, () => ProcessarComVendedorAsync(texto)))
        {
            CodigoEntrada = string.Empty;
            return;
        }

        await ProcessarComVendedorAsync(texto);
    }, limparCodigoEmErro: true);

    private async Task ProcessarComVendedorAsync(string texto)
    {
        // PDV 15 ("Força escolha do vendedor"; F3-B28): o primeiro item espera o vendedor; o código lido fica guardado e
        // é processado logo depois da escolha.
        if (!string.IsNullOrWhiteSpace(texto) && await AbrirVendedorAntesDoItemAsync(() => ProcessarTextoAsync(texto)))
        {
            CodigoEntrada = string.Empty;
            return;
        }

        await ProcessarTextoAsync(texto);
    }

    /// <summary>O código do campo da venda (ou o guardado pela escolha do vendedor) processado: inclui, pesquisa ou abre o diálogo.</summary>
    private async Task ProcessarTextoAsync(string texto)
    {
        ResultadoEntrada resultado;
        try
        {
            resultado = await ServicoVenda.ProcessarEntradaAsync(texto, MultiplicadorPendente, pesquisaSoNumeros: PesquisaSoNumeros);
        }
        catch (EtiquetaIlegivelException)
        {
            // PDV 10.6 (F3-B21): a etiqueta ilegível bipa, para o operador bipar de novo.
            _atalhos.Bipe();
            throw;
        }

        CodigoEntrada = string.Empty;
        switch (resultado.Tipo)
        {
            case TipoResultadoEntrada.MultiplicadorDefinido:
                MultiplicadorPendente = resultado.Multiplicador;
                break;
            case TipoResultadoEntrada.AbrirPesquisa:
                // Dígitos que não acharam produto na pesquisa só por números: o "3*44" vale para o escolhido.
                var anterior = MultiplicadorPendente;
                if (resultado.Multiplicador is { } multiplicador && multiplicador != 1m)
                {
                    MultiplicadorPendente = multiplicador;
                }

                // O Esc desfaz a quantidade que veio com o código não achado (a fixada antes, no F3, continua).
                await AbrirPesquisaAsync(resultado.TextoPesquisa ?? string.Empty, () => MultiplicadorPendente = anterior);
                break;
            case TipoResultadoEntrada.MontarCombo or TipoResultadoEntrada.EscolherComplementos or TipoResultadoEntrada.InformarPreco
                or TipoResultadoEntrada.EscolherLote or TipoResultadoEntrada.InformarPeso:
                MultiplicadorPendente = null;
                await AbrirProximoDialogoAsync(resultado, null);
                break;
            case TipoResultadoEntrada.ItemIncluido:
                MultiplicadorPendente = null;
                LimparPosVenda();
                Mensagem = null;
                AtualizarTela(resultado.Item?.Sequencia);
                AbrirCascosSeNecessario(resultado.Item);
                break;
            case TipoResultadoEntrada.OrcamentoImportado:
                MultiplicadorPendente = null;
                LimparPosVenda();
                await MostrarOrcamentoImportadoAsync(resultado.Orcamento!, null);
                break;
        }
    }

    /// <summary>A linha de status depois da importação do orçamento (F3-B63): o código, os itens e o aviso, se houver.</summary>
    public static string MensagemOrcamentoImportado(OrcamentoImportado importado)
    {
        ArgumentNullException.ThrowIfNull(importado);
        var texto = $"Orçamento {importado.Codigo} importado ({importado.Itens} item(ns)).";
        return importado.Aviso is { } aviso ? $"{texto} {aviso}" : texto;
    }

    [RelayCommand]
    private Task Pesquisar() => Dialogo is not null ? Task.CompletedTask : Executar(async () =>
    {
        var filtro = CodigoEntrada;
        // A pesquisa inclui o produto escolhido: com a "Força escolha", o vendedor vem antes (F3-B28).
        if (!await AbrirVendedorAntesDoItemAsync(() => AbrirPesquisaAsync(filtro)))
        {
            await AbrirPesquisaAsync(filtro);
        }
    });

    // ---------------------------------------------------------------- vendedor (PDV 15; F3-B28)

    /// <summary>
    /// <c>F7</c> Vendedor (PDV 15; F3-B28): escolhe ou troca o vendedor da venda (sem permissão especial) ou, com o caixa
    /// livre, o da próxima venda. Só com o recurso da onda R3 (fora disso a tecla bipa, <see cref="AcaoLigada"/>).
    /// </summary>
    [RelayCommand]
    private Task Vendedor() => Dialogo is not null ? Task.CompletedTask : Executar(async () =>
    {
        var configuracao = await ServicoVenda.ConfiguracaoVendedorAsync();
        await AbrirDialogoVendedorAsync(new DialogoVendedorViewModel(this, configuracao, ModoEscolhaVendedor.Tecla, null));
    });

    /// <summary>
    /// Com a "Força escolha do vendedor" e nada escolhido, abre a escolha antes do primeiro item e devolve <c>true</c>: o
    /// <paramref name="depois"/> (a inclusão guardada) roda depois dela; o <c>Esc</c> descarta o item.
    /// </summary>
    private async Task<bool> AbrirVendedorAntesDoItemAsync(Func<Task> depois)
    {
        if (!await ServicoVenda.VendedorAntesDoPrimeiroItemAsync())
        {
            return false;
        }

        var configuracao = await ServicoVenda.ConfiguracaoVendedorAsync();
        await AbrirDialogoVendedorAsync(new DialogoVendedorViewModel(this, configuracao, ModoEscolhaVendedor.PrimeiroItem, depois));
        return true;
    }

    public async Task AbrirDialogoVendedorAsync(DialogoVendedorViewModel dialogo)
    {
        AbrirDialogo(dialogo);
        await dialogo.AtualizarAsync();
    }

    /// <summary>Roda a continuação de uma escolha do vendedor (a inclusão guardada, o F10) com o tratamento da tela.</summary>
    public Task ContinuarAposVendedorAsync(Func<Task> continuar) => Executar(continuar, limparCodigoEmErro: true);

    /// <summary>"VENDEDOR: JOÃO" do cabeçalho (ou "ATENDENTE: …"); nulo sem vendedor.</summary>
    private string? TextoVendedor(Venda venda) =>
        venda.VendedorId is { } id
            ? $"{ServicoVenda.RotuloVendedor.ToUpperInvariant()}: {(ServicoVenda.NomeVendedor(id) ?? "?").ToUpperInvariant()}"
            : null;

    [RelayCommand]
    private void Quantidade()
    {
        if (Dialogo is not null)
        {
            return;
        }

        var item = ItemSelecionado is { Cancelado: false } i && ServicoVenda.VendaAberta ? i : null;
        AbrirDialogo(new DialogoQuantidadeViewModel(this, item));
    }

    [RelayCommand]
    private Task RemoverItem() =>
        Dialogo is not null ? Task.CompletedTask : RemoverItemAsync(ItemSelecionado is { Cancelado: false } i ? i.Sequencia : null);

    /// <summary>
    /// F4 Remover item e o "Remover item" da janela do item (PDV 13.1): com <c>pdv.venda.cancelar_item</c> (perfil do
    /// operador) abre o diálogo do cancelamento; sem ela, ou com <c>pdv.cancelar_item_exige_supervisor</c> ligada, o
    /// supervisor libera antes (PIN de outra pessoa, motivo; a liberação vai no item e na auditoria).
    /// </summary>
    public Task RemoverItemAsync(int? sequencia) => Executar(async () =>
    {
        if (!ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException("Não há venda em andamento.");
        }

        if (sequencia is { } escolhida && ServicoVenda.Atual!.ObterItem(escolhida) is { Cancelado: false, EhCasco: true })
        {
            // Recusado antes do diálogo e do PIN do supervisor: o casco sai pelo item cheio (10.12).
            throw new RegraNegocioException(Venda.MensagemCascoPeloItemCheio);
        }

        if (!await ServicoVenda.CancelarItemExigeLiberacaoAsync())
        {
            AbrirDialogo(new DialogoRemoverItemViewModel(this, sequencia, null));
            return;
        }

        // O supervisor libera ESTE item (o pedido mostra qual e quanto vale); no diálogo, a sequência fica travada.
        var item = sequencia is { } seq ? ServicoVenda.Atual!.ObterItem(seq) : null;
        if (item is not { Cancelado: false })
        {
            throw new RegraNegocioException("Selecione o item a cancelar (setas ↑/↓ ou clique) antes de pedir a liberação.");
        }

        PedirLiberacao(Core.Caixa.PermissoesPdv.CancelarItem, DescreverCancelamento(item), concedida =>
        {
            AbrirDialogo(new DialogoRemoverItemViewModel(this, item.Sequencia, concedida));
            return Task.CompletedTask;
        });
    });

    /// <summary>"Cancelar item 2 — CERV BRAHMA LT 350ML (12,000 UN, R$ 38,28)" (o combo, com o total das linhas).</summary>
    private string DescreverCancelamento(ItemVenda item)
    {
        if (item.Kit is { } kit)
        {
            var linhas = ServicoVenda.Atual!.LinhasDoCombo(kit.GrupoId);
            return $"Cancelar o combo do item {item.Sequencia} — {kit.Descricao} (R$ {NumeroBr.Dinheiro(linhas.Sum(l => l.ValorLiquido))})";
        }

        return $"Cancelar item {item.Sequencia} — {item.Descricao} ({NumeroBr.Quantidade(item.Quantidade)} {item.Unidade}, R$ {NumeroBr.Dinheiro(item.ValorLiquido)})";
    }

    /// <summary>
    /// Diminuir a quantidade sem poder cancelar item sozinho (F3, janela do item, "−"; PDV 13.1): o supervisor libera e a
    /// redução vira o cancelamento parcial liberado (linha cancelada, <c>autorizado_por_id</c> e as auditorias).
    /// </summary>
    public void PedirLiberacaoReducao(ReducaoExigeLiberacaoException e)
    {
        ArgumentNullException.ThrowIfNull(e);
        AtualizarTela();
        MostrarMensagem(e.Message, erro: true);
        PedirLiberacao(Core.Caixa.PermissoesPdv.CancelarItem, e.Acao, async concedida =>
        {
            var restante = await ServicoVenda.CancelarItemAsync(e.Sequencia, e.Quantidade, concedida);
            FecharDialogo(restante?.Sequencia,
                $"{NumeroBr.Quantidade(e.Quantidade)} do item {e.Sequencia} cancelado(s) com liberação de {concedida.Supervisor.Nome}.");
            AbrirCascosSeNecessario(restante);
        });
    }

    /// <summary>
    /// Duplo clique num item lançado (decisão 65): a janela do item, com a quantidade, o desconto e o "Remover item" —
    /// as mesmas regras do F3, do F6 e do F4. Item cancelado não abre.
    /// </summary>
    [RelayCommand]
    private void AbrirItem(ItemLinhaViewModel? linha)
    {
        if (Dialogo is not null || linha is null || !ServicoVenda.VendaAberta)
        {
            return;
        }

        if (linha.Cancelado)
        {
            MostrarMensagem($"Item {linha.Sequencia} cancelado: não pode ser alterado.", erro: true);
            FocoNoCodigoSolicitado?.Invoke(this, EventArgs.Empty);
            return;
        }

        ItemSelecionado = Itens.FirstOrDefault(i => i.Sequencia == linha.Sequencia && !i.EhComponente) ?? linha;
        AbrirDialogo(new DialogoItemViewModel(this, linha.Sequencia));
    }

    /// <summary>
    /// Botão da barra de funções: o mesmo comando da tecla; depois, sem diálogo aberto, o foco volta ao campo de código
    /// (o leitor de código de barras digita no campo focado).
    /// </summary>
    [RelayCommand]
    private async Task AcionarAtalho(AtalhoBarraViewModel? atalho)
    {
        if (atalho is null || Dialogo is not null)
        {
            return;
        }

        if (atalho.Comando is IAsyncRelayCommand assincrono)
        {
            await assincrono.ExecuteAsync(null);
        }
        else if (atalho.Comando.CanExecute(null))
        {
            atalho.Comando.Execute(null);
        }

        if (Dialogo is null)
        {
            FocoNoCodigoSolicitado?.Invoke(this, EventArgs.Empty);
        }
    }

    /// <summary>
    /// F3 e a janela do item: muda a quantidade (regras do Core: inteiro fora das unidades fracionáveis, fator da embalagem,
    /// combo e casco não mudam, desconto e limite). Devolve se o diálogo dos cascos trazidos abriu (10.12).
    /// </summary>
    public async Task<bool> AlterarQuantidadeAsync(ItemVenda item, decimal quantidade)
    {
        ArgumentNullException.ThrowIfNull(item);
        await ServicoVenda.AlterarQuantidadeAsync(item.Sequencia, quantidade);
        AtualizarTela(item.Sequencia);

        // Alterar a quantidade do item cheio pergunta de novo os cascos trazidos (10.12).
        return AbrirCascosSeNecessario(item);
    }

    /// <summary>
    /// F6 e a janela do item (PDV 12.2, 12.3): aplica o desconto no item (<paramref name="sequencia"/>) ou no total (nulo);
    /// acima do limite do operador, o supervisor libera (PIN, motivo e o limite dele) e a liberação entra em
    /// <c>liberacoes</c> da venda (C10a). <paramref name="aoAplicar"/> recebe a mensagem do desconto aplicado.
    /// </summary>
    public async Task AplicarDescontoAsync(int? sequencia, Desconto desconto, Action<string> aoAplicar)
    {
        ArgumentNullException.ThrowIfNull(desconto);
        ArgumentNullException.ThrowIfNull(aoAplicar);
        var resultado = sequencia is { } seq
            ? await ServicoVenda.DescontoItemAsync(seq, desconto)
            : await ServicoVenda.DescontoTotalAsync(desconto);
        if (resultado.Situacao == SituacaoDesconto.ExigeLiberacao)
        {
            var permissao = sequencia is null ? Core.Caixa.PermissoesPdv.DescontoTotal : Core.Caixa.PermissoesPdv.DescontoItem;
            var limite = Sessao.Operador?.LimiteDescontoEfetivoPct ?? 0m;
            var pedido = resultado.PercentualPedido;
            var porque = Sessao.Operador?.Tem(permissao) == true
                ? $"seu limite: {NumeroBr.Percentual(limite)}%"
                : "sem a permissão de desconto";
            PedirLiberacao(
                permissao,
                $"Desconto de {NumeroBr.Percentual(pedido)}% ({porque})",
                async concedida =>
                {
                    var liberacao = new Liberacao(concedida.Supervisor.Id, concedida.Supervisor.LimiteDescontoPct, concedida.Motivo,
                        concedida.ConcedidaEm, concedida.Supervisor.Master);
                    var liberado = sequencia is { } s
                        ? await ServicoVenda.DescontoItemAsync(s, desconto, liberacao)
                        : await ServicoVenda.DescontoTotalAsync(desconto, liberacao);
                    if (!liberado.Aplicado)
                    {
                        throw new RegraNegocioException(
                            $"Desconto de {NumeroBr.Percentual(pedido)}% excede também o limite do supervisor ({NumeroBr.Percentual(liberacao.LimiteEfetivoPct)}%).");
                    }

                    aoAplicar($"Desconto de R$ {NumeroBr.Dinheiro(liberado.Valor)} aplicado com liberação de {concedida.Supervisor.Nome}.");
                });
            return;
        }

        if (!resultado.Aplicado)
        {
            throw new RegraNegocioException($"Desconto de {NumeroBr.Percentual(resultado.PercentualPedido)}% não aplicado.");
        }

        aoAplicar($"Desconto de R$ {NumeroBr.Dinheiro(resultado.Valor)} aplicado.");
    }

    [RelayCommand]
    private void Desconto()
    {
        if (Dialogo is not null)
        {
            return;
        }

        if (!ServicoVenda.VendaAberta)
        {
            MostrarMensagem("Não há venda em andamento.", erro: true);
            return;
        }

        AbrirDialogo(new DialogoMenuDescontoViewModel(this, ItemSelecionado, AcrescimoDisponivel));
    }

    [RelayCommand]
    private Task Concluir() => Executar(async () =>
    {
        if (Dialogo is DialogoPagamentoViewModel pagamento)
        {
            await pagamento.FinalizarSeQuitadaAsync();
            return;
        }

        if (Dialogo is not null)
        {
            return;
        }

        if (!ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException("Inclua itens antes de concluir a venda.");
        }

        // PDV 15 ("Solicita vendedor na finalização"; F3-B28): a venda sem vendedor pede o vendedor antes do pagamento;
        // o Esc segue sem ele, salvo com a "Força escolha" (aí volta aos itens). Com a baixa interna oferecida na loja
        // (F3-B52), a pergunta passa ao primeiro pagamento que não seja a baixa (a baixa não tem vendedor).
        if (await ServicoVenda.VendedorNaFinalizacaoAsync() && !await ServicoVenda.BaixaInternaOferecidaAsync())
        {
            var configuracao = await ServicoVenda.ConfiguracaoVendedorAsync();
            await AbrirDialogoVendedorAsync(new DialogoVendedorViewModel(this, configuracao, ModoEscolhaVendedor.Finalizacao, IrAoPagamentoAsync));
            return;
        }

        await IrAoPagamentoAsync();
    });

    /// <summary>O F10 depois das conferências da tela: o pagamento, ou o supervisor do limite de valor (F3-B24).</summary>
    private async Task IrAoPagamentoAsync()
    {
        try
        {
            await AbrirPagamentoAsync(null);
        }
        catch (LimiteValorExigeLiberacaoException e)
        {
            PedirLiberacaoLimiteValor(e);
        }
    }

    /// <summary>
    /// F10 (16.1): vai ao pagamento — ou reabre a tela de pagamento da venda que já estava nele — passando antes pelo limite de
    /// valor da venda (PDV 29.3; F3-B24) com a <paramref name="liberacaoLimite"/> do supervisor, quando houver.
    /// </summary>
    private async Task AbrirPagamentoAsync(LiberacaoConcedida? liberacaoLimite)
    {
        if (ServicoVenda.Atual!.Status == StatusVenda.EmAndamento)
        {
            await ServicoVenda.IniciarPagamentoAsync(liberacaoLimite);
        }
        else
        {
            // A tela de pagamento reaberta (a liberação da forma negada a fechou) não mostra o "Falta" do preço parcelado sem
            // o pagamento parcelado: os preços voltam aos do F8 antes, com a auditoria (F3-B18).
            await ServicoVenda.VoltarDoPrecoParceladoAsync();
            // A venda que voltou ao pagamento depois de uma queda (32.3) também passa pelo limite (F3-B24); com a baixa
            // interna oferecida (F3-B52), o limite fica para os pagamentos que não sejam a baixa, salvo se a venda já tem um.
            if (await ServicoVenda.LimiteNoF10Async())
            {
                await ServicoVenda.ConferirLimiteValorAsync(liberacaoLimite);
            }

            await ServicoVenda.CarregarRegrasPagamentoAsync();
        }

        string? recusa = null;
        try
        {
            if (await FinalizarQuitadaAsync())
            {
                return;
            }
        }
        catch (RegraNegocioException e)
        {
            // Paga, mas a finalização é recusada (falta o cliente, os pagamentos passam do total): a tela de pagamento tem o
            // F5 e o Del que resolvem.
            recusa = e.Message;
            AtualizarTela();
        }

        var dialogo = await DialogoPagamentoViewModel.CriarAsync(this);
        if (recusa is not null)
        {
            dialogo.Erro = recusa;
        }

        AbrirDialogo(dialogo);
    }

    /// <summary>Finaliza a venda que já está paga (0.14.1, README › decisão 120); falso = não está, nada foi feito.</summary>
    public async Task<bool> FinalizarQuitadaAsync()
    {
        if (ServicoVenda.Atual is not { Quitada: true })
        {
            return false;
        }

        VendaFinalizada(await ServicoVenda.FinalizarAsync());
        return true;
    }

    /// <summary>
    /// Venda acima de <c>pdv.limite_valor_venda</c> sem <c>pdv.venda.exceder_limite_valor</c> (PDV 29.3; D15; F3-B24): o
    /// supervisor com a permissão libera (PIN e motivo), e o F10 segue para o pagamento com a liberação. Negada, a venda
    /// continua na tela, como estava.
    /// </summary>
    public void PedirLiberacaoLimiteValor(LimiteValorExigeLiberacaoException e)
    {
        ArgumentNullException.ThrowIfNull(e);
        AtualizarTela();
        MostrarMensagem(e.Message, erro: true);
        PedirLiberacao(Core.Caixa.PermissoesPdv.ExcederLimiteValor, e.Acao, AbrirPagamentoAsync);
    }

    /// <summary>F5 Cliente (PDV 14.1–14.2; O8 do dono): só quando o cliente pede; nada é perguntado no fluxo padrão.</summary>
    [RelayCommand]
    private void Cliente()
    {
        if (Dialogo is not null)
        {
            return;
        }

        if (!ServicoVenda.VendaAberta)
        {
            MostrarMensagem("Não há venda em andamento: registre um item antes de identificar o cliente.", erro: true);
            return;
        }

        AbrirDialogo(new DialogoClienteViewModel(this, null));
    }

    /// <summary>
    /// Venda sem estoque com o bloqueio ligado (PDV 29.1): o supervisor com <c>pdv.venda.vender_sem_estoque</c> libera o
    /// produto nesta venda; o operador registra o item de novo.
    /// </summary>
    public void PedirLiberacaoEstoque(EstoqueInsuficienteException e)
    {
        ArgumentNullException.ThrowIfNull(e);
        MostrarMensagem(e.Message, erro: true);
        CodigoEntrada = string.Empty;
        PedirLiberacao(Core.Caixa.PermissoesPdv.VenderSemEstoque, "Venda sem estoque", async concedida =>
        {
            await ServicoVenda.LiberarSemEstoqueAsync(e.ProdutoId, concedida);
            FecharDialogo(mensagem: $"Venda sem estoque liberada por {concedida.Supervisor.Nome}: registre o item de novo.");
        });
    }

    /// <summary>
    /// Shift+F4 (PDV 13.2; O6 do dono): cancela a venda em andamento com o motivo em texto livre (15 a 255). Sem
    /// <c>pdv.venda.cancelar_venda_aberta</c> (fora do perfil do operador), o supervisor libera antes do motivo.
    /// </summary>
    [RelayCommand]
    private void CancelarVenda()
    {
        if (Dialogo is not null)
        {
            return;
        }

        if (!ServicoVenda.VendaAberta)
        {
            MostrarMensagem("Não há venda em andamento.", erro: true);
            return;
        }

        var operador = Sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");
        var titulo = $"Cancelar a venda inteira {ServicoVenda.Atual!.NumeroExibicao} (R$ {NumeroBr.Dinheiro(ServicoVenda.Atual.Total)})";
        if (operador.Tem(Core.Caixa.PermissoesPdv.CancelarVendaAberta))
        {
            AbrirDialogo(new DialogoMotivoCancelamentoViewModel(this, titulo, motivo => CancelarVendaEmAndamentoAsync(motivo, null)));
            return;
        }

        PedirLiberacao(Core.Caixa.PermissoesPdv.CancelarVendaAberta, "Cancelar a venda em andamento", concedida =>
        {
            AbrirDialogo(new DialogoMotivoCancelamentoViewModel(this, titulo, motivo => CancelarVendaEmAndamentoAsync(motivo, concedida)));
            return Task.CompletedTask;
        });
    }

    private async Task CancelarVendaEmAndamentoAsync(string motivo, LiberacaoConcedida? liberacao)
    {
        await ServicoVenda.CancelarVendaAsync(motivo, liberacao);
        VendaRecuperada = false;
        MultiplicadorPendente = null;
        FecharDialogo(mensagem: liberacao is null ? "Venda cancelada." : $"Venda cancelada com liberação de {liberacao.Supervisor.Nome}.");
        // Desativação pedida durante a venda: com o caixa livre, vai para a tela de desativação (SYNC 3.8).
        _shell.AoMudarSituacao(_sync.Situacao);
    }

    /// <summary>
    /// F12 Gestão de vendas (PDV 22.1; C11b): as vendas da sessão aberta, com a reimpressão e o cancelamento da venda
    /// paga. <c>pdv.venda.consultar</c> está no perfil do operador; sem ela, a liberação do supervisor.
    /// </summary>
    [RelayCommand]
    private Task GestaoVendas() => Dialogo is not null ? Task.CompletedTask : AbrirGestaoVendasAsync();

    /// <param name="depois">O que fazer com a lista aberta (F11 › 4 e 5: a última venda já escolhida).</param>
    public Task AbrirGestaoVendasAsync(Func<DialogoGestaoVendasViewModel, Task>? depois = null) => Executar(async () =>
    {
        if (Sessao.SessaoCaixa is null)
        {
            throw new RegraNegocioException(Data.Repositorios.RepositorioCaixa.MensagemSemSessao);
        }

        var operador = Sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");
        async Task Abrir()
        {
            var lista = new DialogoGestaoVendasViewModel(this);
            await lista.AtualizarAsync();
            AbrirDialogo(lista);
            if (depois is not null)
            {
                await depois(lista);
            }
        }

        if (operador.Tem(Core.Caixa.PermissoesPdv.ConsultarVendas))
        {
            await Abrir();
            return;
        }

        PedirLiberacao(Core.Caixa.PermissoesPdv.ConsultarVendas, "Gestão de vendas", _ => Abrir());
    });

    /// <summary>
    /// F11 › 4 (22.2): reimprime direto a última venda paga da sessão (sem a cancelada no caixa ou no ERP; sem nenhuma, a
    /// última encerrada, com a recusa dela; nunca a suspensa do topo, F3-B29).
    /// </summary>
    public Task ReimprimirUltimaAsync() => AbrirGestaoVendasAsync(async lista =>
    {
        if (lista.SelecionarUltimaEncerrada(l => l.Ativa))
        {
            await lista.ReimprimirCommand.ExecuteAsync(null);
        }
    });

    /// <summary>
    /// F11 › 5 (13.3): "Cancelar última venda" — a última venda paga da sessão, no diálogo do cancelamento (sem a cancelada
    /// ou devolvida no ERP, F3-B29: essa não se cancela mais no caixa). Sem nenhuma cancelável, a última encerrada, para a
    /// recusa dela aparecer ("já está cancelada", "teve devolução registrada no ERP"); nunca a suspensa do topo, que o
    /// Ctrl+Del recuperaria para a tela.
    /// </summary>
    public Task CancelarUltimaAsync() => AbrirGestaoVendasAsync(async lista =>
    {
        if (lista.SelecionarUltimaEncerrada(l => l.Cancelavel))
        {
            await lista.CancelarSelecionadaCommand.ExecuteAsync(null);
        }
    });

    /// <summary>Reimpressão (22.2): o comprovante aparece na impressora simulada, como o da venda.</summary>
    public void MostrarCupom(string texto)
    {
        TrocoTexto = null;
        UltimoCupom = texto;
    }

    /// <summary>Venda paga cancelada (13.3): o dinheiro devolvido sai da gaveta estimada (a faixa do limite acompanha).</summary>
    public void VendaFinalizadaCancelada(ResultadoCancelamentoFinalizada resultado)
    {
        ArgumentNullException.ThrowIfNull(resultado);
        TrocoTexto = resultado.Cancelamento.SaiDaGaveta > 0m ? $"DEVOLVER R$ {NumeroBr.Dinheiro(resultado.Cancelamento.SaiDaGaveta)}" : null;
        AtualizarGaveta();
        MostrarMensagem(string.Join(" ", [$"Venda {resultado.Venda.NumeroExibicao} cancelada.", .. resultado.Instrucoes, .. resultado.Avisos]),
            erro: resultado.Avisos.Count > 0);
    }

    [RelayCommand]
    private void Ajuda()
    {
        if (Dialogo is null)
        {
            AbrirDialogo(new DialogoAjudaViewModel(this));
        }
    }

    /// <summary>O ⚙ da barra: o mesmo do F11 › 8.</summary>
    [RelayCommand]
    private Task Central() => Dialogo is not null ? Task.CompletedTask : AbrirCentralAsync();

    /// <summary>O ícone ⚠ da barra: a Central, que abre no Painel de saúde (as mesmas regras do ⚙).</summary>
    [RelayCommand]
    private Task PainelSaude() => Central();

    /// <summary>
    /// O "⇅ N" da barra (Central do PDV, bloco G7; pedido do dono de 04/11/2026): a Central › 4 Sincronização, nas vendas
    /// que a nuvem ainda não confirmou (as regras do ⚙: o caixa livre, fora da D22). Sem <c>pdv.diagnostico.ver</c>, a aba
    /// pede o supervisor (Ctrl+L) e abre depois do PIN.
    /// </summary>
    [RelayCommand]
    private Task Pendentes() => Dialogo is not null ? Task.CompletedTask : AbrirCentralAsync(Servicos.Diagnostico.AbasCentral.Sincronizacao.Codigo);

    /// <summary>
    /// Uma tecla do mapa na tela de venda (F3-B13; PDV 28.3): a ação habilitada que este caixa tem roda o mesmo comando do
    /// botão; a desabilitada no ERP ou a que ainda não existe nesta versão bipa com "Ação indisponível" (não abre nada).
    /// </summary>
    [RelayCommand(CanExecute = nameof(PodeTeclaAtalho))]
    private void TeclaAtalho(string acao)
    {
        if (Disponivel(acao, out var alvo))
        {
            if (alvo.CanExecute(null))
            {
                alvo.Execute(null);
            }

            return;
        }

        var a = Mapa.Da(acao);
        _atalhos.Bipe();
        MostrarMensagem($"{MensagemAcaoIndisponivel} ({a.Tecla} {a.Rotulo})", erro: true);
    }

    /// <summary>
    /// Se a tecla é da venda agora (a ligação de teclado só consome a tecla quando é): com um diálogo aberto, só o
    /// bloquear e o sincronizar (que já valiam por cima dele) — e, na tela de pagamento, o concluir, que finaliza a venda já
    /// paga —, e as demais ficam com o diálogo e os campos dele; sem
    /// diálogo, toda tecla do mapa, menos as de edição do campo de código (Ctrl+A/C/V/X/Z/Y) de uma ação que não faria
    /// nada, que continuam editando o texto (PDV 28.3).
    /// </summary>
    private bool PodeTeclaAtalho(string acao)
    {
        var disponivel = Disponivel(acao, out _);
        if (Dialogo is not null)
        {
            return (disponivel && acao is AcoesAtalho.BloquearTerminal or AcoesAtalho.SincronizarAgora)
                   || (acao == AcoesAtalho.ConcluirVenda && Dialogo is DialogoPagamentoViewModel);
        }

        return disponivel || !TeclasEdicao.Contains(Mapa.Da(acao).Tecla);
    }

    /// <summary>As teclas de edição de texto que um atalho sem efeito não tira do campo (PDV 28.3).</summary>
    private static readonly HashSet<string> TeclasEdicao = new(StringComparer.OrdinalIgnoreCase)
    {
        "Ctrl+A", "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+Z", "Ctrl+Y",
    };

    private bool Disponivel(string acao, [System.Diagnostics.CodeAnalysis.NotNullWhen(true)] out System.Windows.Input.ICommand? alvo)
    {
        alvo = null;
        return Mapa.Da(acao).Habilitado && AcaoLigada(acao) && _acoes.TryGetValue(acao, out alvo);
    }

    /// <summary>
    /// A ação que depende de uma regra da loja ou da nuvem: o <c>Ctrl+F6</c> só com <c>pdv.altera_preco_pdv</c> ligada e o
    /// recurso da onda (F3-B16; PDV 10.5: "flag desligada → a ação não aparece"), o <c>F8</c> e o <c>Alt+G</c> só com o recurso
    /// (F3-B17, F3-B18); as demais, sempre.
    /// </summary>
    private bool AcaoLigada(string acao) => acao switch
    {
        AcoesAtalho.AlterarPreco => _recursoOnda && _alterarPrecoNaLoja,
        // O F8 (F3-B17) grava a ação nova de auditoria tipo_preco_alterado: o Atacado só com o recurso da onda (Padrões da
        // Fase 3). A volta ao Varejo fica fora do portão: se o recurso sumir no meio de uma venda no Atacado (a API voltou de
        // versão), o operador ainda desfaz a troca (a auditoria dela fica no caixa até o recurso voltar, AcoesAuditoriaFase3).
        AcoesAtalho.TipoPreco => _recursoOnda || VendaNoAtacado,
        // O Alt+G (F3-B18) é uma tela nova da onda R3: só com o recurso. Como o F8, desfazer o gelado fica fora do portão (o
        // recurso que some no meio de uma venda com item gelado).
        AcoesAtalho.Gelada => _recursoOnda || VendaComGelado,
        // O Alt+V (F3-B20) é uma tela nova da onda R3 (os lotes da loja): só com o recurso.
        AcoesAtalho.ProdutosVencidos => _recursoOnda,
        // O Ctrl+L e o Ctrl+P (F3-B26) também: telas novas da onda R3, só de leitura.
        AcoesAtalho.ConsultaPreco or AcoesAtalho.TabelaPrecos => _recursoOnda,
        // O F7 (F3-B28) também: uma tela nova da onda R3 (o vendedor e a comissão na nuvem). Sem vendedor na loja (D28),
        // fica fora; a venda que já tem um (o recurso ou os vendedores que somem no meio dela) ainda o troca ou tira.
        AcoesAtalho.Vendedor => (_recursoOnda && _haVendedores) || ServicoVenda.Atual is { Aberta: true, VendedorId: not null },
        // O Ctrl+Espaço (F3-B23) é uma tela nova da onda R3: só com o recurso. Recuperar fica fora do portão enquanto houver
        // suspensa (o recurso que some com vendas suspensas: elas ainda voltam à tela e se resolvem).
        AcoesAtalho.SuspenderVenda => _recursoOnda,
        AcoesAtalho.RecuperarVenda => _recursoOnda || _haSuspensas,
        // O Ctrl+T (F3-B47) grava o troca.registrada: só com ele anunciado (desde o F3-B53); antes, "Ação indisponível".
        AcoesAtalho.TrocaProdutos => _recursoTroca,
        // O Ctrl+Shift+T (F3-B49) imprime o cupom que o Ctrl+T lê: o mesmo portão; até o anúncio, "Ação indisponível".
        AcoesAtalho.CupomTrocaUltima => _recursoTroca,
        // O F9 (F3-B63) importa o orçamento: a chave da loja e o recurso da onda R5; a venda que já tem um ainda o tira.
        AcoesAtalho.PedidosOrcamentos => _orcamentoDisponivel || ServicoVenda.Atual is { Aberta: true, Orcamento: not null },
        _ => true,
    };

    private bool VendaNoAtacado => ServicoVenda.Atual is { Aberta: true, TipoPreco: TipoPrecoVenda.Atacado };

    private bool VendaComGelado => ServicoVenda.Atual is { Aberta: true } v && v.ItensAtivos.Any(i => i.Gelado);

    /// <summary>
    /// A barra foi montada com o F8 e o Alt+G assim (<see cref="AplicarMapa"/>): sem o recurso da onda eles só aparecem
    /// enquanto a venda está no Atacado ou tem item gelado, e a <see cref="AtualizarTela"/> remonta a barra quando isso muda.
    /// </summary>
    private (bool TipoPreco, bool Gelada) _ligadasDaVendaNaBarra;

    private (bool TipoPreco, bool Gelada) LigadasDaVenda => (TemAcao(AcoesAtalho.TipoPreco), TemAcao(AcoesAtalho.Gelada));

    /// <summary>
    /// O preço parcelado na tela de pagamento (PDV 11.2; F3-B18): só com o recurso da onda R3 (grava o
    /// <c>tipo_preco_alterado</c>); sem ele, as parcelas ficam informativas na maquininha, como antes.
    /// </summary>
    public bool PrecoParceladoDisponivel => _recursoOnda;

    /// <summary>O F6 › 3 Acréscimo no total (F3-B16): só com o recurso da onda (a tela grava o <c>acrescimo_total</c>).</summary>
    public bool AcrescimoDisponivel => _recursoOnda;

    /// <summary>A mensagem da tecla de uma ação desabilitada ou que este caixa ainda não tem (PDV 28.3).</summary>
    public const string MensagemAcaoIndisponivel = "Ação indisponível";

    /// <summary>A ação existe nesta versão do caixa (a tecla dela faz algo quando habilitada).</summary>
    public bool TemAcao(string acao) => _acoes.ContainsKey(acao) && AcaoLigada(acao);

    /// <summary>
    /// A ação existe nesta versão, mas a regra da loja a deixa de fora (o <c>Ctrl+F6</c> sem <c>pdv.altera_preco_pdv</c>). Sem
    /// o recurso da onda a causa não é a loja (a API ainda não anunciou a R3): aí o F1 a trata como de uma próxima versão.
    /// </summary>
    public bool DesligadaNaLoja(string acao) =>
        _acoes.ContainsKey(acao) && _recursoOnda && !AcaoLigada(acao)
        && ((acao == AcoesAtalho.AlterarPreco && !_alterarPrecoNaLoja) || (acao == AcoesAtalho.Vendedor && !_haVendedores));

    /// <summary>As ligações de teclado do mapa (a View as aplica): uma por gesto, com a ação de cada tecla.</summary>
    public IEnumerable<(Avalonia.Input.KeyGesture Gesto, string Acao)> TeclasDaVenda() =>
        Mapa.Teclas.SelectMany(a => ServicoAtalhos.Gestos(a.Tecla).Select(g => (g, a.Acao)));

    /// <summary>
    /// Relê o mapa (ao abrir a venda e depois de cada pull) e, se mudou, remonta a barra, a legenda e as teclas: a tecla
    /// trocada no ERP vale no caixa depois do pull, sem reabrir a tela (critério 28.4).
    /// </summary>
    public async Task RecarregarAtalhosAsync()
    {
        var mapa = await _atalhos.RecarregarAsync();
        var recurso = await ServicoVenda.RecursoDaOndaAsync();
        var alterarPrecoNaLoja = await ServicoVenda.AlteraPrecoNaLojaAsync();
        var haSuspensas = (await ServicoVenda.SuspensasAsync()).Count > 0;
        var haVendedores = recurso && (await ServicoVenda.VendedoresAsync()).Count > 0;
        var recursoTroca = await ServicoVenda.TrocaDisponivelAsync();
        var orcamento = await ServicoVenda.OrcamentoDisponivelAsync();
        OperacoesVale = await ServicoVenda.OperacoesValeAsync();
        var ligadasMudaram = recurso != _recursoOnda || alterarPrecoNaLoja != _alterarPrecoNaLoja || haSuspensas != _haSuspensas
                             || haVendedores != _haVendedores || recursoTroca != _recursoTroca || orcamento != _orcamentoDisponivel;
        _recursoOnda = recurso;
        _recursoTroca = recursoTroca;
        _orcamentoDisponivel = orcamento;
        _alterarPrecoNaLoja = alterarPrecoNaLoja;
        _haSuspensas = haSuspensas;
        _haVendedores = haVendedores;
        if (mapa.Assinatura != Mapa.Assinatura || ligadasMudaram)
        {
            AplicarMapa(mapa);
        }
    }

    private void AplicarMapa(MapaAtalhos mapa)
    {
        Mapa = mapa;
        _ligadasDaVendaNaBarra = LigadasDaVenda;
        var barra = mapa.Barra(a => TemAcao(a.Acao) && a.Acao != AcoesAtalho.ConfiguracaoTerminal, MaximoBotoesBarra - 1)
            .Select(a => new AtalhoBarraViewModel(a.Tecla, a.Rotulo, _acoes[a.Acao], Destaque: a.Acao == AcoesAtalho.ConcluirVenda))
            .ToList();
        // A engrenagem no fim da barra (Central do PDV, bloco G3): o mesmo do Funções › 8, com a tecla de Funções do mapa.
        // Fica mesmo com `configuracao_terminal` desligada no ERP (PDV 28.3, decisão 101): ela é a opção 8 do menu (que
        // não depende da tabela) e o caminho do técnico (decisão 68); desligada, só a tecla dela (Ctrl+Alt+C) bipa.
        barra.Add(new AtalhoBarraViewModel(TeclaDaCentral, "⚙ Central", CentralCommand));
        Atalhos = barra;
        var metade = (barra.Count + 1) / 2;
        Legenda1 = string.Join("  ", barra.Take(metade).Select(b => b.Rotulo));
        Legenda2 = string.Join("  ", barra.Skip(metade).Select(b => b.Rotulo));
        TeclasAlteradas?.Invoke(this, EventArgs.Empty);
    }

    /// <summary>
    /// Ctrl+N Nova venda (PDV 28.3): com o caixa livre, limpa o que ficou da venda anterior (o troco e o cupom na tela, o
    /// multiplicador, o código digitado e o vendedor escolhido no F7 para a próxima venda, F3-B28; o tipo de preço volta
    /// sozinho ao varejo, porque cada venda começa nele, F3-B17);
    /// com a venda em andamento, pergunta "Suspender (S) / Cancelar (C) / Voltar (Esc)" (o S só com o recurso da onda, F3-B23).
    /// </summary>
    [RelayCommand]
    private void NovaVenda()
    {
        if (Dialogo is not null)
        {
            return;
        }

        if (ServicoVenda.VendaAberta)
        {
            AbrirDialogo(new DialogoNovaVendaViewModel(this, ServicoVenda.Atual!.NumeroExibicao, ServicoVenda.Atual.Total, TemAcao(AcoesAtalho.SuspenderVenda)));
            return;
        }

        LimparPosVenda();
        MultiplicadorPendente = null;
        CodigoEntrada = string.Empty;
        VendaRecuperada = false;
        ServicoVenda.EsquecerVendedorEscolhido();
        MostrarMensagem("Pronto para a nova venda.", erro: false);
        FocoNoCodigoSolicitado?.Invoke(this, EventArgs.Empty);
    }

    /// <summary>"C" na Nova venda com itens: o cancelamento da venda em andamento do Shift+F4 (motivo e, sem a permissão, o supervisor).</summary>
    public void CancelarParaNovaVenda()
    {
        Dialogo = null;
        CancelarVenda();
    }

    // ---------------------------------------------------------------- suspender e recuperar (PDV 22.3; F3-B23)

    /// <summary>
    /// <c>Ctrl+Espaço</c> (PDV 22.3; F3-B23): suspende a venda da tela e deixa o caixa livre para o próximo cliente. As
    /// recusas (pagamento eletrônico, nenhum item, o limite <c>pdv.limite_venda_em_aberto</c>) ficam na mensagem.
    /// </summary>
    [RelayCommand]
    private Task Suspender() => Dialogo is not null ? Task.CompletedTask : SuspenderAtualAsync();

    /// <summary>"S" na Nova venda com itens (28.3) e o <c>Ctrl+Espaço</c>.</summary>
    public Task SuspenderAtualAsync() => Executar(async () =>
    {
        Dialogo = null;
        if (!ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException("Não há venda em andamento para suspender.");
        }

        Venda venda;
        try
        {
            venda = await ServicoVenda.SuspenderAsync();
        }
        catch (Data.Repositorios.LimiteSuspensasException e)
        {
            // A dica da tecla é a do mapa da loja (F3-B13), que o repositório não conhece.
            throw new RegraNegocioException(Data.Repositorios.RepositorioVendas.MensagemLimiteSuspensas(e.Limite, _atalhos.TeclaRecuperarVenda));
        }

        VendaRecuperada = false;
        LimparPosVenda();
        MultiplicadorPendente = null;
        CodigoEntrada = string.Empty;
        await AtualizarSuspensasAsync();
        FecharDialogo(mensagem:
            $"Venda {venda.NumeroExibicao} (R$ {NumeroBr.Dinheiro(venda.Total)}) suspensa: o caixa está livre. " +
            $"{Mapa.Da(AcoesAtalho.RecuperarVenda).Tecla} recupera.");
        // Desativação pedida durante a venda: com o caixa livre, vai para a tela de desativação (SYNC 3.8).
        _shell.AoMudarSituacao(_sync.Situacao);
    });

    /// <summary><c>Ctrl+Shift+Espaço</c> (PDV 22.3): a lista das suspensas deste caixa, para recuperar ou cancelar.</summary>
    [RelayCommand]
    private Task VendasSuspensas() => Dialogo is not null ? Task.CompletedTask : AbrirSuspensasAsync();

    /// <param name="aviso">O motivo de a lista abrir sozinha (o fechamento bloqueado pelas suspensas, F3-Q28 = (A)).</param>
    public Task AbrirSuspensasAsync(string? aviso = null) => Executar(async () =>
    {
        var lista = new DialogoVendasSuspensasViewModel(this) { Aviso = aviso };
        await lista.AtualizarAsync();
        if (lista.Linhas.Count == 0)
        {
            await AtualizarSuspensasAsync();
            throw new RegraNegocioException("Nenhuma venda suspensa neste caixa.");
        }

        AbrirDialogo(lista);
    });

    /// <summary>
    /// Recupera a suspensa escolhida (Enter na lista ou no F12; 22.3): com o caixa livre; a de outra sessão de caixa, só
    /// depois da confirmação (S), porque passa para a sessão atual.
    /// </summary>
    public Task RecuperarSuspensaAsync(VendaSuspensaResumo suspensa, Func<Task>? depois = null)
    {
        ArgumentNullException.ThrowIfNull(suspensa);
        if (ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException(Data.Repositorios.RepositorioVendas.MensagemOutraVendaNaTela);
        }

        if (ServicoVenda.DeOutraSessao(suspensa))
        {
            if (suspensa.TemPagamento)
            {
                // O dinheiro lançado é da gaveta da outra sessão: não passa para esta (só o cancelamento, pelo Del).
                throw new RegraNegocioException(Venda.MensagemRecuperarComPagamentoDeOutraSessao);
            }

            var quando = TimeZoneInfo.ConvertTime(suspensa.SuspensaEm, ServicoCaixa.DiaOperacionalAtual().Fuso).ToString("dd/MM HH:mm", NumeroBr.Cultura);
            AbrirDialogo(new DialogoConfirmacaoViewModel(
                this,
                "Recuperar venda de outra sessão",
                $"A venda {suspensa.NumeroExibicao} (R$ {NumeroBr.Dinheiro(suspensa.Total)}) foi suspensa em {quando}, em outra sessão de caixa. " +
                "Ela passa para a sessão atual. Recuperar?",
                () => RecuperarConfirmadaAsync(suspensa, transferir: true, depois)));
            return Task.CompletedTask;
        }

        return RecuperarConfirmadaAsync(suspensa, transferir: false, depois);
    }

    private async Task RecuperarConfirmadaAsync(VendaSuspensaResumo suspensa, bool transferir, Func<Task>? depois)
    {
        var venda = await ServicoVenda.RecuperarSuspensaAsync(suspensa.Id, transferir);
        VendaRecuperada = false;
        LimparPosVenda();
        await AtualizarSuspensasAsync();
        var mensagem = $"Venda {venda.NumeroExibicao} recuperada: continue ou conclua ({Mapa.Da(AcoesAtalho.ConcluirVenda).Tecla}).";
        // F3-B74 (PDV 24.1): a suspensa manteve a reserva do orçamento até vencer; recuperá-la renova. O Del da lista
        // (recuperar para cancelar, o "depois") não renova: o cancelamento solta a reserva logo em seguida.
        var renovacao = depois is null ? await ServicoVenda.RenovarReservaOrcamentoAsync() : null;
        FecharDialogo(mensagem: renovacao?.Aviso is { } aviso ? $"{mensagem} {aviso}" : mensagem);
        if (renovacao is { Recusada: true })
        {
            AbrirDialogo(new DialogoConfirmacaoViewModel(
                this,
                $"Orçamento {renovacao.Codigo} na venda recuperada",
                ServicoVenda.PerguntaRenovacaoRecusada(renovacao),
                RemoverOrcamentoAsync));
            return;
        }

        if (depois is not null)
        {
            await depois();
        }
    }

    /// <summary>
    /// Del na lista das suspensas (e <c>Ctrl+Del</c> no F12): recupera e abre o cancelamento da venda inteira (o mesmo do
    /// Shift+F4). A de outra sessão com pagamento lançado não volta à tela (o dinheiro é da gaveta da outra sessão): o
    /// motivo, e sem a permissão o supervisor, cancelam-na direto (<see cref="ServicoVenda.CancelarSuspensaDeOutraSessaoAsync"/>).
    /// </summary>
    public Task CancelarSuspensaAsync(VendaSuspensaResumo suspensa)
    {
        ArgumentNullException.ThrowIfNull(suspensa);
        if (!ServicoVenda.DeOutraSessao(suspensa) || !suspensa.TemPagamento)
        {
            return RecuperarSuspensaAsync(suspensa, () =>
            {
                CancelarVenda();
                return Task.CompletedTask;
            });
        }

        if (ServicoVenda.VendaAberta)
        {
            throw new RegraNegocioException(Data.Repositorios.RepositorioVendas.MensagemOutraVendaNaTela);
        }

        var operador = Sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");
        var titulo = $"Cancelar a venda suspensa {suspensa.NumeroExibicao} (R$ {NumeroBr.Dinheiro(suspensa.Total)}), de outra sessão de caixa";
        if (operador.Tem(Core.Caixa.PermissoesPdv.CancelarVendaAberta))
        {
            AbrirDialogo(new DialogoMotivoCancelamentoViewModel(this, titulo, motivo => CancelarSuspensaDeOutraSessaoAsync(suspensa, motivo, null)));
            return Task.CompletedTask;
        }

        PedirLiberacao(Core.Caixa.PermissoesPdv.CancelarVendaAberta, "Cancelar a venda suspensa", concedida =>
        {
            AbrirDialogo(new DialogoMotivoCancelamentoViewModel(this, titulo, motivo => CancelarSuspensaDeOutraSessaoAsync(suspensa, motivo, concedida)));
            return Task.CompletedTask;
        });
        return Task.CompletedTask;
    }

    private async Task CancelarSuspensaDeOutraSessaoAsync(VendaSuspensaResumo suspensa, string motivo, LiberacaoConcedida? liberacao)
    {
        var venda = await ServicoVenda.CancelarSuspensaDeOutraSessaoAsync(suspensa.Id, motivo, liberacao);
        await AtualizarSuspensasAsync();
        FecharDialogo(mensagem: $"Venda suspensa {venda.NumeroExibicao} cancelada" +
                                (liberacao is null ? "." : $" com liberação de {liberacao.Supervisor.Nome}."));
    }

    /// <summary>Relê se há suspensa e remonta a barra quando o <c>Ctrl+Shift+Espaço</c> entra ou sai dela.</summary>
    public async Task AtualizarSuspensasAsync()
    {
        var haSuspensas = (await ServicoVenda.SuspensasAsync()).Count > 0;
        if (haSuspensas != _haSuspensas)
        {
            _haSuspensas = haSuspensas;
            AplicarMapa(Mapa);
        }
    }

    /// <summary>F11 Funções (PDV 28.2): sangria, reforço, fechamento, resumo diário, status do sync e vasilhames.</summary>
    [RelayCommand]
    private void Funcoes()
    {
        if (Dialogo is null)
        {
            AbrirDialogo(new DialogoFuncoesViewModel(this));
        }
    }

    [RelayCommand]
    private void Mover(string direcao)
    {
        if (Itens.Count == 0)
        {
            return;
        }

        var i = ItemSelecionado is null ? Itens.Count : Itens.IndexOf(ItemSelecionado);
        i = direcao switch
        {
            "acima" => Math.Max(0, i - 1),
            "abaixo" => Math.Min(Itens.Count - 1, i + 1),
            "inicio" => 0,
            _ => Itens.Count - 1,
        };
        ItemSelecionado = Itens[i];
    }

    /// <summary>Ctrl+Alt+T (PDV 6.8): sem permissão, com a auditoria <c>editar</c> (Central do PDV, bloco G11).</summary>
    [RelayCommand]
    private Task AlternarTema() => Executar(() => _shell.Servico<ServicoParametrosLocais>().AlternarTemaAsync(Sessao.Operador?.Id));

    /// <summary>
    /// F11 › 7 ou Ctrl+Alt+B (PDV 7.4; bloco G11): bloqueia a tela agora, com a venda em andamento guardada; só o PIN do
    /// operador ou um supervisor desbloqueia. Com um diálogo aberto, o diálogo fica como estava atrás do bloqueio.
    /// </summary>
    [RelayCommand]
    private Task BloquearTela() => BloquearTelaAsync();

    public Task BloquearTelaAsync() => _shell.BloquearTelaAsync(this, BloqueioTela.ComoManual);

    /// <summary>De volta do bloqueio: o foco volta ao campo de código (ou ao diálogo, que pede o foco ao aparecer).</summary>
    public void AposDesbloqueio()
    {
        AtualizarHora();
        if (Dialogo is null)
        {
            FocoNoCodigoSolicitado?.Invoke(this, EventArgs.Empty);
        }
    }

    partial void OnItemSelecionadoChanged(ItemLinhaViewModel? value)
    {
        if (value is null)
        {
            PainelDescricao = string.Empty;
            PainelDetalhe = string.Empty;
            // O resto do painel sai depois: o AtualizarTela limpa a lista e seleciona de novo no mesmo passo, e a foto do
            // mesmo item não pisca (a seleção nova cancela a limpeza).
            var consulta = ++_consultaPainel;
            Dispatcher.UIThread.Post(() =>
            {
                if (consulta == _consultaPainel)
                {
                    LimparPainel();
                }
            }, DispatcherPriority.Background);
            return;
        }

        PainelDescricao = value.EhComponente ? value.Item.Descricao : value.Descricao;
        PainelDetalhe = value.EhComponente
            ? $"{value.Quantidade} no combo {value.Item.Kit!.Descricao}"
            : $"{value.Quantidade} x {value.Unitario}" + (value.Etiqueta is { } e ? $"  {e}" : string.Empty)
              + (value.Cancelado ? "  (CANCELADO)" : string.Empty);
        _ = AtualizarPainelAsync(value);
    }

    /// <summary>
    /// O resto do painel do item (PDV 9.1; F3-B24): a origem do preço, o lote, o estoque estimado (ou os combos montáveis) e a
    /// foto, consultados sem travar a tela; a resposta de uma seleção já trocada é descartada. Uma falha (banco, disco) deixa o
    /// painel só com a descrição, como antes.
    /// </summary>
    public async Task AtualizarPainelAsync(ItemLinhaViewModel linha)
    {
        ArgumentNullException.ThrowIfNull(linha);
        var consulta = ++_consultaPainel;
        var tituloCombo = linha.EhTituloCombo;
        try
        {
            var painel = await ServicoVenda.PainelItemAsync(linha.Item, tituloCombo);
            if (consulta != _consultaPainel)
            {
                return;
            }

            PainelOrigem = painel.Origem;
            PainelLote = painel.Lote;
            PainelLoteVencido = painel.SituacaoLote == SituacaoValidade.Vencido;
            PainelLoteAVencer = painel.SituacaoLote == SituacaoValidade.AVencer;
            PainelEstoque = painel.Estoque;

            var foto = await ServicoVenda.FotoDoItemAsync(linha.Item, tituloCombo);
            if (consulta != _consultaPainel)
            {
                return;
            }

            MostrarFoto(foto);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            if (consulta == _consultaPainel)
            {
                LimparPainel();
            }
        }
    }

    /// <summary>A foto do painel: a imagem do cache, o placeholder (tem foto e ela não abre) ou nada (sem foto, chave desligada).</summary>
    private void MostrarFoto(FotoItem? foto)
    {
        if (foto is null)
        {
            TrocarFoto(null, null, placeholder: false);
            return;
        }

        if (foto.Caminho is not null && foto.Sha256 == _fotoPainelSha && PainelFoto is not null)
        {
            ServicoVenda.MarcarFotoEmUso(foto.Sha256);
            return;
        }

        var imagem = CarregarImagem(foto.Caminho);
        TrocarFoto(imagem, imagem is null ? null : foto.Sha256, placeholder: imagem is null);
    }

    private void TrocarFoto(Avalonia.Media.Imaging.Bitmap? imagem, string? sha256, bool placeholder)
    {
        var anterior = PainelFoto;
        PainelFoto = imagem;
        PainelFotoPlaceholder = placeholder;
        _fotoPainelSha = sha256;
        ServicoVenda.MarcarFotoEmUso(sha256);
        if (anterior is not null && !ReferenceEquals(anterior, imagem))
        {
            anterior.Dispose();
        }
    }

    private void LimparPainel()
    {
        PainelOrigem = PainelLote = PainelEstoque = null;
        PainelLoteVencido = PainelLoteAVencer = false;
        TrocarFoto(null, null, placeholder: false);
    }

    /// <summary>
    /// Abre a imagem do cache pela memória (o arquivo não fica preso: o descarte LRU pode apagá-lo); a que não abre (o
    /// conteúdo confere com o sha256 mas não é uma imagem) vira nula, e a tela mostra o placeholder.
    /// </summary>
    public static Avalonia.Media.Imaging.Bitmap? CarregarImagem(string? caminho)
    {
        if (caminho is null)
        {
            return null;
        }

        try
        {
            using var fluxo = new MemoryStream(File.ReadAllBytes(caminho));
            return new Avalonia.Media.Imaging.Bitmap(fluxo);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return null;
        }
    }

    public void AtualizarTela(int? selecionar = null)
    {
        if (LigadasDaVenda != _ligadasDaVendaNaBarra)
        {
            // Sem o recurso da onda, o F8 e o Alt+G entram e saem da barra com o Atacado e o gelado da venda (AcaoLigada).
            AplicarMapa(Mapa);
        }

        var venda = ServicoVenda.Atual;
        var selecionadoAntes = selecionar ?? ItemSelecionado?.Sequencia;
        Itens.Clear();
        AlertaEstoque = ServicoVenda.AvisoEstoque;
        AlertaLote = venda is { Aberta: true } ? ServicoVenda.AvisoLote : null;
        AlertaLoteVencido = AlertaLote is not null && ServicoVenda.AvisoLoteVencido;
        if (venda is null || !venda.Aberta)
        {
            CaixaLivre = true;
            CabecalhoVenda = $"CAIXA LIVRE · {Sessao.Operador?.Nome}";
            ItensTexto = "Itens: 0";
            SubtotalTexto = DescontosTexto = AcrescimosTexto = TotalTexto = "0,00";
            EconomiaTexto = DicaPrecoTexto = CascosDescontadosTexto = TipoPrecoAtivoTexto = null;
            ItemSelecionado = null;
            return;
        }

        var combos = new HashSet<Guid>();
        foreach (var item in venda.Itens)
        {
            var quemCancelou = item.CanceladoPorId == Sessao.Operador?.Id ? Sessao.Operador?.Nome : null;
            if (item.Kit is { } kit)
            {
                // Combo: título + componentes indentados (Desmembra Produto Kit ligado; o recolhido entra com a chave).
                if (combos.Add(kit.GrupoId))
                {
                    var linhas = venda.LinhasDoCombo(kit.GrupoId, incluirCanceladas: item.Cancelado);
                    Itens.Add(new ItemLinhaViewModel(item, quemCancelou, _fuso, TipoLinha.TituloCombo, linhas));
                    foreach (var linha in linhas)
                    {
                        Itens.Add(new ItemLinhaViewModel(linha, quemCancelou, _fuso, TipoLinha.ComponenteCombo, linhas));
                    }
                }

                continue;
            }

            Itens.Add(new ItemLinhaViewModel(item, quemCancelou, _fuso, cascos: venda.ExigeCascos(item) ? venda.Cascos(item.Sequencia) : null,
                promocao: venda.PromocoesEmVigor?.Lista.FirstOrDefault(p => p.Id == item.PromocaoId)?.Nome));
        }

        CaixaLivre = false;
        CabecalhoVenda = $"VENDA {venda.NumeroExibicao}  ·  Balcão  ·  Preço: {venda.TipoPreco.ToUpperInvariant()}"
                         + (venda.CpfCnpjNota is { } doc ? $"  ·  {(doc.Length == 11 ? "CPF" : "CNPJ")} {doc}" : venda.ClienteId is not null ? "  ·  CLIENTE" : string.Empty)
                         + (TextoVendedor(venda) is { } vendedor ? $"  ·  {vendedor}" : string.Empty)
                         + (venda.Status == StatusVenda.EmPagamento ? "  ·  EM PAGAMENTO" : string.Empty);
        TipoPrecoAtivoTexto = venda.TipoPreco switch
        {
            TipoPrecoVenda.Atacado => $"PREÇO ATACADO ({Mapa.Da(AcoesAtalho.TipoPreco).Tecla} volta ao varejo)",
            // F3-B18: o parcelado sai com o pagamento parcelado (Del na tela de pagamento).
            TipoPrecoVenda.Parcelado => "PREÇO PARCELADO (remova o pagamento parcelado para voltar)",
            _ => null,
        };
        ItensTexto = $"Itens: {venda.QtdItens} ({NumeroBr.Quantidade(venda.VolumeTotal)} vol.)";
        SubtotalTexto = NumeroBr.Dinheiro(venda.SubtotalBruto);
        var descontos = venda.DescontoItens + venda.DescontoTotal;
        DescontosTexto = descontos > 0m ? "-" + NumeroBr.Dinheiro(descontos) : "0,00";
        AcrescimosTexto = NumeroBr.Dinheiro(venda.AcrescimoTotal);
        TotalTexto = NumeroBr.Dinheiro(venda.Total);
        EconomiaTexto = venda.EconomiaAtacado > 0m ? $"Economia atacado: R$ {NumeroBr.Dinheiro(venda.EconomiaAtacado)}" : null;
        CascosDescontadosTexto = venda.CascosDescontados.Count == 0
            ? null
            : "Cascos descontados: " + string.Join(" · ", venda.CascosDescontados.Select(c => $"{c.Quantidade} {c.Descricao}"))
              + $"  -{NumeroBr.Dinheiro(venda.DescontoCascos)}";
        ItemSelecionado = Itens.FirstOrDefault(i => i.Sequencia == selecionadoAntes && !i.EhComponente) ?? Itens.LastOrDefault(i => !i.EhComponente);
        if (venda.ItensAtivos.LastOrDefault() is { } ultimo)
        {
            UltimoItemTexto = $"Último: {ultimo.Descricao} {NumeroBr.Dinheiro(ultimo.ValorBruto)}";
        }

        DicaPrecoTexto = Dica(venda);

        foreach (var aviso in venda.ConsumirAvisos())
        {
            MostrarMensagem(aviso, erro: true);
        }
    }

    /// <summary>Dica do último item com uma faixa de preço ao alcance (até metade do limiar, 11.3.1).</summary>
    private static string? Dica(Venda venda)
    {
        foreach (var item in venda.ItensAtivos.Reverse())
        {
            if (venda.DicaPreco(item) is not { } dica)
            {
                continue;
            }

            var faltam = dica.Faltam.ToString("0.###", NumeroBr.Cultura);
            return dica.Origem == OrigemPreco.GrupoMix || dica.GrupoNome is not null
                ? $"Faltam {faltam} do {dica.GrupoNome} para {item.Descricao} a R$ {NumeroBr.Preco(dica.Preco)}"
                : $"Faltam {faltam} para o preço de atacado de {item.Descricao} (R$ {NumeroBr.Preco(dica.Preco)})";
        }

        return null;
    }

    /// <summary>F4 na pesquisa (F2-B35): o diálogo dos saldos online do produto; Esc volta à <paramref name="pesquisa"/>.</summary>
    public async Task AbrirOutrasLojasAsync(DialogoPesquisaViewModel pesquisa, ProdutoVenda produto)
    {
        var dialogo = new DialogoOutrasLojasViewModel(this, pesquisa, produto);
        AbrirDialogo(dialogo);
        await dialogo.ConsultarAsync();
    }

    private async Task AbrirPesquisaAsync(string filtro, Action? aoDesistir = null)
    {
        var dialogo = new DialogoPesquisaViewModel(this, filtro) { AoDesistir = aoDesistir };
        AbrirDialogo(dialogo);
        await dialogo.AtualizarAsync(filtro);
        CodigoEntrada = string.Empty;
    }

    private void LimparPosVenda()
    {
        TrocoTexto = null;
        UltimoCupom = null;
    }

    private void MostrarMensagem(string texto, bool erro)
    {
        Mensagem = texto;
        MensagemEhErro = erro;
    }

    /// <summary>Indicador da barra (PDV 30.2) e, em desativação com o caixa livre, a troca para a tela de desativação.</summary>
    private void AplicarSituacao(SituacaoSincronizacao s)
    {
        Online = s.Online;
        var (texto, nivel) = IndicadorSync.Calcular(s, DateTimeOffset.UtcNow);
        ConexaoTexto = texto;
        ConexaoOk = nivel == NivelIndicador.Ok;
        ConexaoFalha = nivel == NivelIndicador.Erro;
        ConexaoDetalhe = s.Erro;
        PendentesTexto = $"⇅ {s.Pendentes}";
        // Pull novo com sucesso: os atalhos podem ter mudado no ERP (critério 28.4). Só a tela que está na frente relê (a
        // que ficou atrás do bloqueio relê quando volta, pelo relógio de 1 s).
        if (s.UltimoPullSucessoEm is { } pull && pull != _ultimoPullVisto && ReferenceEquals(_shell.PaginaAtual, this))
        {
            _ultimoPullVisto = pull;
            _ = RecarregarAtalhosAsync();
        }
    }

    /// <summary>Ctrl+Alt+S "Sincronizar agora" (PDV 30.2).</summary>
    [RelayCommand]
    private void SincronizarAgora()
    {
        _sync.SincronizarAgora();
        MostrarMensagem("Sincronizando agora…", erro: false);
    }

    private void AtualizarHora()
    {
        Hora = TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, _fuso).ToString("HH:mm", NumeroBr.Cultura);
        AlertaSessao = ServicoCaixa.AvaliarSessao().Mensagem;
        if (ReferenceEquals(_shell.PaginaAtual, this))
        {
            // Bloqueio por inatividade (bloco G11; desligado por padrão): só a tela que está na frente confere.
            _shell.ConferirInatividade(this);
        }

        AtualizarGaveta();
        AtualizarSaude();
        // "Offline há N min" e "Cadastros de N dias atrás" andam com o relógio, sem esperar o ciclo.
        AplicarSituacao(_sync.Situacao);
    }

    /// <summary>O ícone ⚠ lê a última rodada do Painel de saúde (em memória: nada roda aqui).</summary>
    private void AtualizarSaude()
    {
        var problemas = _shell.Servico<Servicos.Diagnostico.VerificadorSaude>().Ultimo.Itens
            .Where(i => i.Nivel == Servicos.Diagnostico.NivelSaude.Problema).ToList();
        SaudeTexto = problemas.Count == 0 ? null : problemas.Count == 1 ? $"⚠ {problemas[0].Nome}" : $"⚠ {problemas.Count} problemas";
        SaudeDica = problemas.Count == 0
            ? null
            : $"{string.Join(" · ", problemas.Select(p => $"{p.Nome}: {p.Frase}"))} Clique (ou {TeclaDaCentral}) para ver o Painel de saúde e o que fazer.";
    }

    /// <summary>Faixa do limite de gaveta da última apuração do caixa (20.4).</summary>
    private void AtualizarGaveta()
    {
        var gaveta = ServicoCaixa.Gaveta;
        AlertaGavetaAmbar = gaveta.Faixa == Core.Caixa.FaixaGaveta.Alerta ? gaveta.Mensagem : null;
        AlertaGavetaVermelho = gaveta.Faixa == Core.Caixa.FaixaGaveta.Bloqueio ? gaveta.Mensagem : null;
    }

    /// <summary>
    /// As recusas que o supervisor pode liberar, cada uma com o pedido dela: sem estoque (29.1), a redução da quantidade
    /// (13.1), o peso digitado (10.7) e o limite de dinheiro na gaveta (20.4). Um lugar só, para a tela, os diálogos e a ação já
    /// liberada que bate na regra seguinte. Falso = a recusa não tem liberação (quem chamou mostra a mensagem).
    /// </summary>
    public bool PedirLiberacaoDaRecusa(RegraNegocioException recusa)
    {
        // F3-B74: no diálogo de um item da importação do orçamento, a recusa que se libera (o estoque com o bloqueio) deixa o
        // item de fora com o motivo, como os itens que entram direto ("registre o item de novo" não serve ali); a importação
        // segue com o próximo.
        if (_importacao is { EmDialogo: not null } && recusa is EstoqueInsuficienteException)
        {
            _ = DesistirDoDialogoAsync(recusa.Message.TrimEnd('.'));
            return true;
        }

        switch (recusa)
        {
            case EstoqueInsuficienteException e:
                AtualizarTela();
                PedirLiberacaoEstoque(e);
                return true;
            case ReducaoExigeLiberacaoException e:
                PedirLiberacaoReducao(e);
                return true;
            case PesoExigeLiberacaoException e:
                PedirLiberacaoPeso(e);
                return true;
            case Core.Caixa.LimiteGavetaAtingidoException e:
                // PDV 20.4: a venda nova não começa; o supervisor pode liberar uma venda (`pdv.caixa.ignorar_limite_sangria`).
                MostrarMensagem(e.Message, erro: true);
                CodigoEntrada = string.Empty;
                AtualizarTela();
                AtualizarGaveta();
                PedirLiberacao(Core.Caixa.PermissoesPdv.IgnorarLimiteSangria, "Venda acima do limite de dinheiro na gaveta", async concedida =>
                {
                    await ServicoCaixa.LiberarLimiteGavetaAsync(concedida);
                    FecharDialogo(mensagem: $"Uma venda liberada acima do limite de gaveta por {concedida.Supervisor.Nome}: registre o item de novo.");
                });
                return true;
            default:
                return false;
        }
    }

    private async Task Executar(Func<Task> acao, bool limparCodigoEmErro = false)
    {
        try
        {
            await acao();
        }
        catch (RegraNegocioException e) when (PedirLiberacaoDaRecusa(e))
        {
            if (limparCodigoEmErro)
            {
                CodigoEntrada = string.Empty;
            }
        }
        catch (RegraNegocioException e)
        {
            MostrarMensagem(e.Message, erro: true);
            if (limparCodigoEmErro)
            {
                CodigoEntrada = string.Empty;
            }

            AtualizarTela();
        }
        catch (Exception e)
        {
            await _shell.TratarErroInesperadoAsync(e);
        }
    }
}
