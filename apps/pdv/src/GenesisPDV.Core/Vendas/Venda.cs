using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;

namespace GenesisPDV.Core.Vendas;

/// <summary>Cabeçalho de <c>vendas</c> gravado no banco local, usado para reconstituir a venda.</summary>
public sealed record EstadoVenda(
    Guid Id,
    long Numero,
    string NumeroExibicao,
    Guid LojaId,
    Guid CaixaId,
    int NumeroCaixa,
    Guid? TerminalId,
    Guid? SessaoCaixaId,
    string Modo,
    string Status,
    string StatusFiscal,
    Guid OperadorId,
    string TipoPreco,
    decimal DescontoTotal,
    decimal? DescontoTotalPct,
    decimal AcrescimoTotal,
    DateTimeOffset IniciadaEm,
    DateTimeOffset? FinalizadaEm = null,
    DateOnly? DiaOperacional = null,
    Guid? VendedorId = null,
    Guid? ClienteId = null,
    string? CpfCnpjNota = null,
    string? NomeNota = null,
    DateTimeOffset? CanceladaEm = null,
    Guid? CanceladaPorId = null,
    Guid? CancelamentoAutorizadoPorId = null,
    string? MotivoCancelamento = null,
    string? CancelamentoOrigem = null,
    Guid? EventoFinalizacaoId = null,
    string? Observacao = null,
    string? DescontoTotalOrigem = null,
    Guid? IdadeConfirmadaPorId = null,
    DateTimeOffset? IdadeConfirmadaEm = null,
    string? TipoPrecoAntesParcelado = null);

/// <summary>
/// Agregado da venda do PDV: itens, descontos, pagamentos, totais e troco (PDV 10–17, 34.1). Toda regra de valor
/// mora aqui; quem chama só persiste o resultado depois de cada operação (PDV 32.3).
/// </summary>
public sealed partial class Venda
{
    public const int MaximoItens = 990;
    public const int MaximoPagamentos = 10;
    public const decimal QuantidadeMaxima = 9999.999m;

    /// <summary>
    /// O maior <c>valor_bruto</c> de uma linha que o contrato da venda aceita (<c>dinheiro = decimalTexto(13, 2)</c> do
    /// <c>venda.finalizada</c>; F3-B16): acima disso a nuvem recusaria o evento inteiro, então a linha é recusada no caixa.
    /// </summary>
    public const decimal ValorBrutoMaximo = 9_999_999_999_999.99m;

    /// <summary>
    /// <c>vendas.motivo_cancelamento</c> (O6 do dono; <c>MOTIVO_CANCELAMENTO_VENDA_*</c> do contrato, sincronizacao.md 9.9):
    /// texto livre de 15 a 255 caracteres. Fora disso a nuvem recusa o <c>venda.cancelada</c> (<c>PAYLOAD_INVALIDO</c>).
    /// </summary>
    public const int MotivoCancelamentoMinimo = 15;
    public const int MotivoCancelamentoMaximo = 255;

    /// <summary><c>liberacoes[].motivo</c> do payload (sincronizacao.md 9.7): de 1 a 255 caracteres sem os espaços das pontas.</summary>
    public const int MotivoLiberacaoMaximo = 255;

    /// <summary>
    /// O motivo da baixa interna (PDV 16.14; F3-B52), gravado em <c>vendas.observacao</c>: de 3 a 255 caracteres contados e
    /// gravados sem os espaços das pontas ("lata amassada", "consumo da equipe"). O contrato aceita até 500.
    /// </summary>
    public const int MotivoBaixaInternaMinimo = 3;
    public const int MotivoBaixaInternaMaximo = 255;

    /// <summary>Valores de <c>vendas.desconto_total_origem</c>.</summary>
    public const string OrigemDescontoOperador = "operador";
    public const string OrigemDescontoCliente = "cliente";
    public const string OrigemDescontoOrcamento = "orcamento";

    private readonly List<ItemVenda> _itens = [];
    private readonly List<PagamentoVenda> _pagamentos = [];
    private readonly List<string> _avisos = [];
    private readonly List<LiberacaoVenda> _liberacoes = [];
    private readonly List<CobrancaPixVenda> _cobrancasPix = [];
    private readonly List<CascoDescontado> _cascosDescontados = [];
    private readonly List<CascoEmprestado> _cascosEmprestados = [];
    private readonly Dictionary<Guid, ProdutoRegistrado> _produtos = [];
    private readonly TimeZoneInfo _fuso;
    private readonly TimeOnly _horaCorte;
    private bool _usaPrecoVolume;

    /// <summary>
    /// Teto (%) do desconto no total em R$ dado pelo operador: o limite dele ou o % já aceito (liberado), o que for maior.
    /// Um recálculo de preço (atacado, mix) que faça o mesmo R$ passar desse % reduz o desconto (decisão 27). Vale também
    /// para o desconto em %: a promoção encolhe a base dele e não conta no limite, então o mesmo % pode passar do teto
    /// quando a base volta a crescer (decisão 127).
    /// </summary>
    private decimal? _tetoDescontoTotalPct;

    /// <summary>
    /// A parte do operador no <see cref="DescontoTotal"/> (PDV 12.2, em R$; com <see cref="DescontoTotalPct"/>, refeita
    /// a cada recálculo). O resto é o <see cref="DescontoCascos"/> (C11c): os dois dividem a coluna <c>desconto_total</c>.
    /// </summary>
    private decimal _descontoTotalOperador;

    private Venda(EstadoVenda e, string fusoHorario, TimeOnly horaCorte, bool usaPrecoVolume)
    {
        Id = e.Id;
        Numero = e.Numero;
        NumeroExibicao = e.NumeroExibicao;
        LojaId = e.LojaId;
        CaixaId = e.CaixaId;
        NumeroCaixa = e.NumeroCaixa;
        TerminalId = e.TerminalId;
        SessaoCaixaId = e.SessaoCaixaId;
        Modo = e.Modo;
        Status = e.Status;
        StatusFiscal = e.StatusFiscal;
        OperadorId = e.OperadorId;
        TipoPreco = e.TipoPreco;
        DescontoTotal = e.DescontoTotal;
        DescontoTotalPct = e.DescontoTotalPct;
        _descontoTotalOperador = e.DescontoTotal;
        AcrescimoTotal = e.AcrescimoTotal;
        IniciadaEm = e.IniciadaEm;
        FinalizadaEm = e.FinalizadaEm;
        DiaOperacional = e.DiaOperacional;
        VendedorId = e.VendedorId;
        ClienteId = e.ClienteId;
        CpfCnpjNota = e.CpfCnpjNota;
        NomeNota = e.NomeNota;
        CanceladaEm = e.CanceladaEm;
        CanceladaPorId = e.CanceladaPorId;
        CancelamentoAutorizadoPorId = e.CancelamentoAutorizadoPorId;
        MotivoCancelamento = e.MotivoCancelamento;
        CancelamentoOrigem = e.CancelamentoOrigem;
        EventoFinalizacaoId = e.EventoFinalizacaoId;
        Observacao = e.Observacao;
        DescontoTotalOrigem = e.DescontoTotalOrigem;
        IdadeConfirmadaPorId = e.IdadeConfirmadaPorId;
        IdadeConfirmadaEm = e.IdadeConfirmadaEm;
        TipoPrecoAntesParcelado = e.TipoPreco == TipoPrecoVenda.Parcelado ? e.TipoPrecoAntesParcelado ?? TipoPrecoVenda.Varejo : null;
        _fuso = Comum.DiaOperacional.ObterFuso(fusoHorario);
        _horaCorte = horaCorte;
        _usaPrecoVolume = usaPrecoVolume;
    }

    public Guid Id { get; }
    public long Numero { get; }
    public string NumeroExibicao { get; }
    public Guid LojaId { get; }
    public Guid CaixaId { get; }
    public int NumeroCaixa { get; }
    public Guid? TerminalId { get; }
    public Guid? SessaoCaixaId { get; private set; }
    public string Tipo => "pdv";
    public string Canal => "pdv";
    public string Modo { get; }
    public string Status { get; private set; }
    public string StatusFiscal { get; private set; }
    public DateOnly? DiaOperacional { get; private set; }
    public Guid OperadorId { get; private set; }
    public Guid? VendedorId { get; private set; }
    public Guid? ClienteId { get; private set; }
    public string? CpfCnpjNota { get; private set; }
    public string? NomeNota { get; private set; }
    /// <summary>
    /// <c>vendas.tipo_preco</c>: começa no varejo em toda venda e muda pelo <c>F8</c> (<see cref="AlterarTipoPreco"/>, PDV
    /// 11.2; F3-B17); o parcelado entra com o pagamento parcelado (<see cref="AplicarPrecoParcelado"/>, F3-B18).
    /// </summary>
    public string TipoPreco { get; private set; }

    /// <summary>
    /// No parcelado (F3-B18), o tipo do <c>F8</c> que a venda tinha antes dele (<c>varejo</c> ou <c>atacado</c>): as linhas sem
    /// preço parcelado seguem nele, e remover o pagamento parcelado volta a ele. Nulo fora do parcelado. Não é coluna da
    /// nuvem: fica só no caixa (<c>estado_operacao.tipo_preco_antes_parcelado</c>), para a venda recuperada voltar certo.
    /// </summary>
    public string? TipoPrecoAntesParcelado { get; private set; }

    public int QtdItens { get; private set; }
    public decimal SubtotalBruto { get; private set; }
    public decimal DescontoItens { get; private set; }
    /// <summary>
    /// <c>desconto_total</c>: o desconto no total do operador mais o <see cref="DescontoCascos"/> (C11c), antes do rateio.
    /// </summary>
    public decimal DescontoTotal { get; private set; }

    /// <summary>
    /// O % do desconto no total <b>do operador</b> (gravado no banco local, para a venda recuperada refazer o valor). O
    /// payload leva o <see cref="DescontoTotalPctDocumento"/>.
    /// </summary>
    public decimal? DescontoTotalPct { get; private set; }

    /// <summary>
    /// <c>desconto_total_pct</c> do documento (sincronizacao.md 9.7): o % do operador só quando ele é o desconto inteiro;
    /// com o crédito dos cascos somado, o <c>desconto_total</c> não é mais esse % da venda e o campo vai nulo (C11c).
    /// </summary>
    public decimal? DescontoTotalPctDocumento => DescontoCascos > 0m || DescontoOrcamento > 0m ? null : DescontoTotalPct;

    /// <summary>
    /// <c>operador</c> quando o operador deu desconto no total (com ou sem os cascos); <c>cliente</c> quando o desconto é
    /// só o crédito dos cascos descontados (C11c: não conta no limite do operador, como o desconto padrão do cliente,
    /// PDV 12.3); nulo sem desconto no total.
    /// </summary>
    public string? DescontoTotalOrigem { get; private set; }

    /// <summary>Cascos excedentes descontados na venda (PDV 10.12; O14 do dono; C11c), um por casco.</summary>
    public IReadOnlyList<CascoDescontado> CascosDescontados => _cascosDescontados;

    /// <summary>Σ valor dos <see cref="CascosDescontados"/>: a parte deles no <see cref="DescontoTotal"/>.</summary>
    public decimal DescontoCascos => _cascosDescontados.Sum(c => c.Valor);

    /// <summary>Cascos emprestados em comodato (PDV 10.12; F3-B40), um por item cheio.</summary>
    public IReadOnlyList<CascoEmprestado> CascosEmprestados => _cascosEmprestados;

    /// <summary>Σ cascos emprestados da venda (todos os cascos): o que o cliente leva em comodato nesta venda.</summary>
    public int TotalEmprestados => _cascosEmprestados.Sum(c => c.Quantidade);

    /// <summary>
    /// O maior saldo de comodato que o supervisor liberou na venda (<see cref="CascoEmprestado.SaldoLiberadoAte"/>); nulo
    /// sem liberação. A conclusão confere o saldo estimado do cliente com os emprestados da venda contra ele e o limite.
    /// </summary>
    public int? ComodatoLiberadoAte => _cascosEmprestados.Max(c => c.SaldoLiberadoAte);

    /// <summary>
    /// A venda teve cascos emprestados nesta instância (restaurada com eles ou com um empréstimo registrado, mesmo desfeito
    /// depois): só então a gravação espelha <c>cascos_emprestados_venda</c>. A venda sem empréstimo não toca a tabela (uma
    /// consulta a menos por gravação, e o banco de antes da migração continua gravável nos testes de migração).
    /// </summary>
    public bool TeveCascosEmprestados { get; private set; }
    public decimal AcrescimoTotal { get; private set; }
    public decimal TaxaServico => 0m;
    public decimal TaxaEntrega => 0m;
    public decimal ValorFrete => 0m;
    public decimal Total { get; private set; }
    public decimal Troco { get; private set; }
    public DateTimeOffset IniciadaEm { get; }
    public DateTimeOffset? FinalizadaEm { get; private set; }
    public DateTimeOffset? CanceladaEm { get; private set; }
    public Guid? CanceladaPorId { get; private set; }
    public Guid? CancelamentoAutorizadoPorId { get; private set; }
    public string? MotivoCancelamento { get; private set; }
    public string? CancelamentoOrigem { get; private set; }
    public Guid? EventoFinalizacaoId { get; private set; }
    public string? Observacao { get; private set; }
    public Guid? IdadeConfirmadaPorId { get; private set; }
    public DateTimeOffset? IdadeConfirmadaEm { get; private set; }

    public IReadOnlyList<ItemVenda> Itens => _itens;
    public IReadOnlyList<PagamentoVenda> Pagamentos => _pagamentos;

    /// <summary>Liberações de supervisor usadas na venda, na ordem (sobem em <c>liberacoes</c>, sincronizacao.md 9.7).</summary>
    public IReadOnlyList<LiberacaoVenda> Liberacoes => _liberacoes;

    /// <summary>
    /// O total até onde a venda está liberada acima de <c>pdv.limite_valor_venda</c> (PDV 29.3; Fase 3, F3-B24): o total
    /// de quando o supervisor liberou (ou o operador com <c>pdv.venda.exceder_limite_valor</c> concluiu), ou o total
    /// confirmado do preço parcelado. Não tem coluna: a venda relida do banco (a volta de uma queda, a suspensa recuperada,
    /// a volta ao gravado depois de uma operação recusada) só fica liberada com a linha <c>limite_valor</c> e até o total
    /// que o supervisor liberou (o <c>depois.total</c> da auditoria <see cref="AcaoAuditoriaLimiteValorLiberado"/> dele,
    /// <see cref="Restaurar"/>), <b>nunca</b> até o total gravado agora: os itens incluídos depois da liberação (o Esc volta
    /// aos itens) são gravados um a um sem passar pelo limite, que só é conferido no <c>F10</c>. Sem a auditoria (a venda
    /// reidratada da nuvem), nulo: o <c>F10</c> pede o supervisor de novo. Nulo = nada liberado.
    /// </summary>
    public decimal? LimiteValorLiberadoAte { get; private set; }

    /// <summary>
    /// A auditoria da venda concluída acima do limite de valor (F3-B24): o <c>depois.total</c> dela é o total liberado. A do
    /// supervisor (<c>autorizado_por_id</c> preenchido) é a que volta com a venda relida (<see cref="LimiteValorLiberadoAte"/>).
    /// </summary>
    public const string AcaoAuditoriaLimiteValorLiberado = "limite_valor_liberado";

    /// <summary><c>cobrancas_pix</c> da venda (PIX estático/manual, 16.7): uma por pagamento PIX lançado.</summary>
    public IReadOnlyList<CobrancaPixVenda> CobrancasPix => _cobrancasPix;
    public IEnumerable<ItemVenda> ItensAtivos => _itens.Where(i => !i.Cancelado);
    public IEnumerable<PagamentoVenda> PagamentosAtivos => _pagamentos.Where(p => p.Ativo);

    /// <summary>Σ quantidade dos itens não cancelados ("17,795 vol." no wireframe).</summary>
    public decimal VolumeTotal => ItensAtivos.Sum(i => i.Quantidade);

    /// <summary>Σ valor aplicado dos pagamentos (sem troco).</summary>
    public decimal Pago => PagamentosAtivos.Sum(p => p.Valor);

    /// <summary>Σ entregue pelo cliente (com o troco).</summary>
    public decimal Recebido => PagamentosAtivos.Sum(p => p.ValorRecebido ?? p.Valor);

    public decimal Falta => Math.Max(0m, Total - Pago);

    public bool Aberta => StatusVenda.Aberta(Status);

    public static string FormatarNumeroExibicao(int lojaCodigo, int numeroCaixa, long numero) =>
        $"L{lojaCodigo:00}-C{numeroCaixa:00}-{numero:000000}";

    /// <summary>Abre a venda no primeiro item (o número já foi reservado em <c>sequencias_locais</c>).</summary>
    /// <param name="vendedorId">O vendedor da venda nova (PDV 15; F3-B28): o escolhido antes do primeiro item ou o padrão.</param>
    public static Venda Iniciar(Guid id, long numero, ContextoVenda contexto, Guid operadorId, DateTimeOffset agora, Guid? vendedorId = null)
    {
        ArgumentNullException.ThrowIfNull(contexto);
        if (numero <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(numero), "O número da venda começa em 1.");
        }

        var estado = new EstadoVenda(
            Id: id,
            Numero: numero,
            NumeroExibicao: FormatarNumeroExibicao(contexto.LojaCodigo, contexto.NumeroCaixa, numero),
            LojaId: contexto.LojaId,
            CaixaId: contexto.CaixaId,
            NumeroCaixa: contexto.NumeroCaixa,
            TerminalId: contexto.TerminalId,
            SessaoCaixaId: contexto.SessaoCaixaId,
            Modo: "balcao",
            Status: StatusVenda.EmAndamento,
            StatusFiscal: Vendas.StatusFiscal.NaoAplicavel,
            OperadorId: operadorId,
            TipoPreco: TipoPrecoVenda.Varejo,
            DescontoTotal: 0m,
            DescontoTotalPct: null,
            AcrescimoTotal: 0m,
            IniciadaEm: agora,
            VendedorId: vendedorId);
        return new Venda(estado, contexto.FusoHorario, contexto.HoraCorteDiaOperacional, contexto.UsaPrecoVolume);
    }

    /// <summary>Reconstitui a venda gravada; os totais são recalculados a partir dos itens.</summary>
    public static Venda Restaurar(
        EstadoVenda estado,
        IEnumerable<ItemVenda> itens,
        IEnumerable<PagamentoVenda> pagamentos,
        string fusoHorario = Comum.DiaOperacional.FusoPadrao,
        TimeOnly horaCorte = default,
        bool usaPrecoVolume = false,
        IEnumerable<LiberacaoVenda>? liberacoes = null,
        IEnumerable<CobrancaPixVenda>? cobrancasPix = null,
        IEnumerable<CascoDescontado>? cascosDescontados = null,
        decimal? limiteValorLiberadoAte = null,
        IEnumerable<CascoEmprestado>? cascosEmprestados = null,
        VinculoOrcamento? orcamento = null,
        decimal descontoOrcamento = 0m)
    {
        var venda = new Venda(estado, fusoHorario, horaCorte, usaPrecoVolume);
        venda.Orcamento = orcamento;
        venda.TeveOrcamento = orcamento is not null;
        venda._itens.AddRange(itens.OrderBy(i => i.Sequencia));
        venda._pagamentos.AddRange(pagamentos.OrderBy(p => p.Sequencia));
        venda._liberacoes.AddRange((liberacoes ?? []).OrderBy(l => l.OcorridoEm).ThenBy(l => l.Id));
        venda._cobrancasPix.AddRange((cobrancasPix ?? []).OrderBy(c => c.PagaEm).ThenBy(c => c.Id));
        venda._cascosDescontados.AddRange((cascosDescontados ?? []).OrderBy(c => c.RegistradoEm).ThenBy(c => c.ProdutoVasilhameId));
        venda._cascosEmprestados.AddRange((cascosEmprestados ?? []).OrderBy(c => c.ProdutoVasilhameId).ThenBy(c => c.Id));
        venda.TeveCascosEmprestados = venda._cascosEmprestados.Count > 0;
        // O `desconto_total` gravado soma as parcelas: a do operador é o que sobra do crédito dos cascos e da parcela do
        // orçamento (F3-B63; a gravada na tabela local, refeita pelo recálculo logo abaixo).
        venda._descontoTotalOperador = Math.Max(0m, estado.DescontoTotal - venda.DescontoCascos - (orcamento is null ? 0m : descontoOrcamento));
        venda.Recalcular(promocoes: ModoPromocoes.Manter);
        venda._avisos.Clear();
        // A linha `limite_valor` (F3-B24) volta liberada só até o total que o supervisor liberou (a auditoria dele), nunca
        // até o total gravado: o item incluído depois da liberação é gravado sem passar pelo limite (só o F10 confere).
        if (limiteValorLiberadoAte is > 0m && venda._liberacoes.Any(l => l.Acao == AcaoLiberacao.LimiteValor))
        {
            venda.LimiteValorLiberadoAte = limiteValorLiberadoAte;
        }

        return venda;
    }

    /// <summary>Mensagens para o operador geradas pelas últimas operações (ex.: desconto no total zerado).</summary>
    public IReadOnlyList<string> ConsumirAvisos()
    {
        var avisos = _avisos.ToList();
        _avisos.Clear();
        return avisos;
    }

    public ItemVenda ObterItem(int sequencia) =>
        _itens.FirstOrDefault(i => i.Sequencia == sequencia)
        ?? throw new RegraNegocioException($"Item {sequencia} não existe nesta venda.");

    // ---------------------------------------------------------------- itens

    /// <summary>Produtos registrados na venda (snapshot da primeira inclusão), para reconstituir a tela e o cupom.</summary>
    public IReadOnlyCollection<ProdutoVenda> ProdutosRegistrados => _produtos.Values.Select(p => p.Produto).ToList();

    /// <summary>
    /// Snapshots da primeira inclusão de cada produto (PDV 11.3), gravados pelo repositório na tabela local
    /// <c>produtos_venda_snapshot</c> no mesmo commit da venda.
    /// </summary>
    public IReadOnlyCollection<KeyValuePair<Guid, ProdutoRegistrado>> Snapshots => _produtos.ToList();

    /// <summary>
    /// Venda recuperada após queda (PDV 32.3): registra os produtos com o snapshot gravado na primeira inclusão (nunca o
    /// espelho atual: um pull no meio da venda não muda os itens já incluídos, 11.3.1), refaz as informações que não são
    /// colunas (embalagem, varejo, etiqueta "ATAC 12+") e volta a recalcular os preços nas próximas mudanças. Não muda
    /// nenhum valor gravado.
    /// </summary>
    /// <param name="snapshots">Lidos de <c>produtos_venda_snapshot</c>.</param>
    /// <param name="semSnapshot">
    /// Produtos sem snapshot (venda gravada antes da tabela existir), lidos do espelho atual: as linhas já gravadas
    /// desses produtos ficam com o preço fixo (não são recalculadas), para o cliente nunca pagar o preço novo por elas.
    /// </param>
    /// <param name="usaPrecoVolume"><c>pdv.usa_preco_volume</c> da loja (a venda gravada não guarda a chave).</param>
    /// <param name="limiteOperadorPct">Limite de desconto do operador: teto dos descontos já aceitos (decisões 27 e 127).</param>
    public void RegistrarProdutos(
        IEnumerable<ProdutoRegistrado> snapshots,
        IEnumerable<ProdutoVenda>? semSnapshot,
        DateTimeOffset agora,
        bool? usaPrecoVolume = null,
        decimal? limiteOperadorPct = null)
    {
        ArgumentNullException.ThrowIfNull(snapshots);
        _usaPrecoVolume = usaPrecoVolume ?? _usaPrecoVolume;
        foreach (var snapshot in snapshots)
        {
            _produtos.TryAdd(snapshot.Produto.Id, snapshot);
        }

        var fixados = new HashSet<Guid>();
        foreach (var produto in semSnapshot ?? [])
        {
            if (!_produtos.ContainsKey(produto.Id))
            {
                Registrar(produto, agora);
                fixados.Add(produto.Id);
            }
        }

        var (porProduto, porGrupo) = QuantidadesDeReferencia();
        foreach (var item in _itens)
        {
            if (!_produtos.TryGetValue(item.ProdutoId, out var registrado))
            {
                // Produto que nem o espelho tem: a linha fica como gravada.
                item.PrecoFixado = true;
                continue;
            }

            if (item.CodigoBarrasId is { } cb && item.Embalagem is null)
            {
                item.Embalagem = registrado.Produto.Precos?.Embalagens?.FirstOrDefault(e => e.CodigoBarrasId == cb);
            }

            if (fixados.Contains(item.ProdutoId))
            {
                // Sem snapshot o varejo da hora da venda é desconhecido: sem "varejo 3,49" nem economia no cupom.
                item.PrecoFixado = true;
                continue;
            }

            item.PrecoVarejo ??= registrado.Produto.PrecoBase;
            if (!item.Cancelado && PrecoPelaRegra(item) && OrigemPreco.PorQuantidade(item.OrigemPreco))
            {
                var r = Resolver(registrado, item, porProduto, porGrupo);
                // O gravado tem a camada de acréscimos (complementos e gelado) por cima do preço da regra.
                if (r.Origem == item.OrigemPreco && r.Preco + item.AcrescimoUnitario == item.PrecoUnitario)
                {
                    item.LimiarPreco = r.Limiar;
                    item.NomeGrupoPreco = r.GrupoNome;
                }
            }
        }

        var limite = limiteOperadorPct ?? 0m;
        foreach (var item in ItensAtivos.Where(i => i.DescontoItem > 0m && i.DescontoItemPct is null))
        {
            item.TetoDescontoPct ??= Math.Max(limite, MedidaItem(item).Percentual);
        }

        if (DescontoTotalDoOperador > 0m)
        {
            _tetoDescontoTotalPct ??= DescontoTotalPct is null
                ? Math.Max(limite, MedidaVenda().Percentual)
                : TetoDoPercentual(MedidaDoPercentual(ItensAtivos.ToList()), limite);
        }
    }

    /// <param name="complementos">
    /// As opções escolhidas no diálogo dos complementos (PDV 10.2; F3-B15), conferidas pelas
    /// <see cref="RegrasComplementos"/> contra o produto lido; nulo = sem complementos, como antes (o produto
    /// <c>com_complementos</c> sem o recurso da onda, F3-B4, vende assim). Lista vazia é a escolha de nenhum (todos os
    /// grupos opcionais).
    /// </param>
    /// <param name="precoDigitado">
    /// O preço (e, no genérico, a descrição) do diálogo de preço do produto que pede preço (PDV 10.4; F3-B16): a linha entra
    /// com <c>origem_preco = 'manual'</c> e o preço digitado (mais os adicionais dos complementos) também no
    /// <c>preco_tabela</c>, porque não é desconto (12.3), e nunca é recalculada. Nulo = o preço da regra 11.3, como antes (o
    /// produto que pede preço sem o recurso da onda, F3-B4, vende assim, e o de preço zero continua recusado).
    /// </param>
    /// <param name="liberaSemPreco">
    /// O operador tem <c>pdv.venda.alterar_preco</c> (a tela confere): o produto de preço zero que não é genérico nem
    /// "Solicita preço" aceita o <paramref name="precoDigitado"/> como o "Solicita preço PDV" (tabela da PDV 10.1). Sem
    /// isso, esse produto continua "Produto sem preço — procure o supervisor".
    /// </param>
    /// <param name="lote">
    /// O lote escolhido na lista ou digitado (PDV 10.8; F3-B20): um para a linha toda (com o multiplicador também). A
    /// regra do vencido, a liberação e o aviso de saldo são da tela (10.10, regras 10 e 13); aqui o texto (até 30) e o
    /// agrupamento: só com o mesmo lote. Nulo = sem lote, como antes.
    /// </param>
    /// <param name="autorizacaoVencido">
    /// O lote vencido (validade antes de hoje no fuso da loja, 10.10 regra 9) só entra com ela (regra 10): o motivo do
    /// operador com <c>pdv.venda.vender_vencido</c>, ou a liberação do supervisor, que vira a linha <c>lote_vencido</c>
    /// do item em <c>liberacoes</c>. A permissão é da tela; aqui, a exigência e a linha.
    /// </param>
    /// <param name="pesoDigitado">
    /// A quantidade do produto pesável veio do teclado (PDV 10.7; 10.10, regras 5 e 6; F3-B21): o item grava
    /// <c>peso_digitado = true</c> e <c>origem_entrada = 'teclado'</c>, nunca agrupa (a linha pesável não agrupa, 10.2) e,
    /// com a liberação do supervisor, ganha a linha <c>peso_manual</c> em <c>liberacoes</c>. A permissão
    /// (<c>pdv.venda.peso_manual</c>) é da tela. Nulo = como antes.
    /// </param>
    public ItemVenda AdicionarItem(
        ProdutoResolvido resolvido,
        decimal multiplicador,
        string? codigoLido,
        DateTimeOffset agora,
        bool agrupar = false,
        string? origemEntrada = null,
        IReadOnlyCollection<Guid>? complementos = null,
        PrecoDigitado? precoDigitado = null,
        bool liberaSemPreco = false,
        LoteItem? lote = null,
        AutorizacaoVencido? autorizacaoVencido = null,
        AutorizacaoPeso? pesoDigitado = null,
        DadosItemOrcamento? orcamento = null) =>
        Atomico(() =>
        {
            var vencido = ExigirAutorizacaoDoVencido(lote, autorizacaoVencido, agora);
            if (pesoDigitado is not null)
            {
                ExigirPesoDigitado(resolvido?.Produto, (resolvido?.Fator ?? 1m) * multiplicador, pesoDigitado);
            }

            var item = AdicionarItemInterno(
                resolvido!, multiplicador, codigoLido, agora, agrupar && pesoDigitado is null && orcamento is null,
                pesoDigitado is null ? origemEntrada : OrigemEntradaItem.Teclado, complementos, precoDigitado, liberaSemPreco, lote, orcamento);
            if (pesoDigitado is not null)
            {
                item.PesoDigitado = true;
                if (pesoDigitado.Liberacao is { } liberacaoPeso)
                {
                    RegistrarLiberacao(liberacaoPeso, AcaoLiberacao.PesoManual, item.Id, null);
                }
            }

            if (vencido && autorizacaoVencido!.Liberacao is { } liberacao)
            {
                RegistrarLiberacao(liberacao, AcaoLiberacao.LoteVencido, item.Id, null);
            }

            return item;
        });

    /// <summary>
    /// O lote vencido (validade antes de hoje no fuso da loja, 10.10 regra 9) só entra com a autorização, com o motivo
    /// (regra 10). Devolve se o lote está vencido.
    /// </summary>
    private bool ExigirAutorizacaoDoVencido(LoteItem? lote, AutorizacaoVencido? autorizacaoVencido, DateTimeOffset agora)
    {
        var vencido = lote?.Validade is { } validade && RegrasLote.Vencido(validade, RegrasLote.Hoje(agora, _fuso));
        if (vencido)
        {
            var motivo = autorizacaoVencido?.Liberacao?.Motivo ?? autorizacaoVencido?.Motivo;
            if (string.IsNullOrWhiteSpace(motivo))
            {
                throw new RegraNegocioException($"{lote!.Texto} está vencido: a venda precisa da liberação, com o motivo.");
            }

            if (motivo.Trim().Length > MotivoLiberacaoMaximo)
            {
                throw new RegraNegocioException($"Informe o motivo da liberação (até {MotivoLiberacaoMaximo} caracteres).");
            }
        }

        return vencido;
    }

    /// <summary>
    /// O peso digitado (10.10, regra 6; F3-B21) é só do produto pesável e só com o peso válido: maior que zero, até 3
    /// casas e até 9.999,999 (a mesma regra do diálogo). A permissão é da tela; aqui a exigência e a linha da liberação.
    /// </summary>
    private static void ExigirPesoDigitado(ProdutoVenda? produto, decimal peso, AutorizacaoPeso autorizacao)
    {
        ArgumentNullException.ThrowIfNull(produto);
        if (!produto.Pesavel)
        {
            throw new RegraNegocioException($"{produto.Descricao} não é pesável: a quantidade não é peso digitado.");
        }

        if (RegrasPeso.MotivoPesoInvalido(peso) is { } motivo)
        {
            throw new RegraNegocioException(motivo);
        }

        if (autorizacao.Liberacao is { } liberacao && string.IsNullOrWhiteSpace(liberacao.Motivo))
        {
            throw new RegraNegocioException("Informe o motivo da liberação do peso digitado.");
        }
    }

    /// <summary>
    /// Inclui o item lido pela etiqueta de balança (PDV 10.6; 10.10, regras 1 a 3 e 7; Fase 3, F3-B21), sempre numa linha
    /// nova (nunca agrupa), com <c>origem_entrada = 'etiqueta'</c>, o código no <c>codigo_lido</c> e
    /// <c>peso_digitado = false</c>. Tipo <b>Valor</b>: o preço é o preço base (o com que a balança imprimiu: o da loja,
    /// sem ele o do produto, sem promocional nem atacado, também no Atacado do F8), a quantidade é arred3(valor ÷ preço)
    /// pelo <see cref="Arredondamento"/>, o <c>valor_bruto</c> é o da etiqueta e a linha (<c>origem_preco = 'balanca'</c>)
    /// nunca é recalculada. Tipo <b>Peso</b>: linha comum, com o peso por quantidade e o preço da 11.3. O produto sem
    /// unidade fracionável entra com a unidade <c>KG</c> no item (o alerta de cadastro é da tela). O lote vencido segue
    /// a regra do <see cref="AdicionarItem"/>.
    /// </summary>
    public ItemVenda AdicionarEtiqueta(
        ProdutoResolvido resolvido,
        EtiquetaLida etiqueta,
        DateTimeOffset agora,
        LoteItem? lote = null,
        AutorizacaoVencido? autorizacaoVencido = null) =>
        Atomico(() =>
        {
            var vencido = ExigirAutorizacaoDoVencido(lote, autorizacaoVencido, agora);
            var item = IncluirEtiqueta(resolvido, etiqueta, agora, lote);
            if (vencido && autorizacaoVencido!.Liberacao is { } liberacao)
            {
                RegistrarLiberacao(liberacao, AcaoLiberacao.LoteVencido, item.Id, null);
            }

            return item;
        });

    /// <summary>A unidade do item da etiqueta quando o produto não é fracionável (10.6: "KG" forçada no item).</summary>
    public const string UnidadeEtiqueta = "KG";

    /// <summary>
    /// A recusa do produto pela etiqueta (10.10, regra 3), antes de abrir a venda: combo, com complementos, genérico e
    /// "Solicita preço PDV" ("Produto não vendido por etiqueta de balança"). Nulo = pode (as demais validações são as da
    /// inclusão).
    /// </summary>
    public static string? MotivoEtiquetaRecusada(ProdutoVenda produto)
    {
        ArgumentNullException.ThrowIfNull(produto);
        return produto.EhKit || produto.Tipo == TipoProduto.ComComplementos || produto.Generico || produto.SolicitaPreco
            ? $"Produto não vendido por etiqueta de balança ({produto.Descricao})."
            : null;
    }

    /// <summary>
    /// As recusas da etiqueta que não dependem do lote (10.10, regra 3; F3-B21): a etiqueta zerada ("sem valor"/"sem
    /// peso"), o produto que não vende por etiqueta (<see cref="MotivoEtiquetaRecusada"/>), o não vendável ou de preço
    /// zero (também no <paramref name="snapshot"/> da primeira inclusão, o preço da venda) e, no tipo Valor, a quantidade
    /// calculada fora de 0,001 a 9.999,999. A tela confere antes da lista dos lotes (para não pedir a liberação do vencido
    /// à toa) e a inclusão confere de novo.
    /// </summary>
    /// <param name="snapshot">O produto como entrou na venda (nulo = ainda não entrou).</param>
    public static void ValidarEtiqueta(ProdutoVenda produto, EtiquetaLida etiqueta, ProdutoVenda? snapshot = null)
    {
        ArgumentNullException.ThrowIfNull(produto);
        ArgumentNullException.ThrowIfNull(etiqueta);
        if (etiqueta.Valor <= 0m)
        {
            throw new RegraNegocioException(etiqueta.PorValor ? "Etiqueta de balança sem valor." : "Etiqueta de balança sem peso.");
        }

        if (MotivoEtiquetaRecusada(produto) is { } recusada)
        {
            throw new RegraNegocioException(recusada);
        }

        ValidarVendavel(produto);
        if (snapshot is not null)
        {
            // O snapshot da primeira inclusão é o preço da venda: o de preço zero nele também não vende por etiqueta.
            ValidarVendavel(snapshot);
        }

        var precoBase = (snapshot ?? produto).PrecoBase;
        if (etiqueta.PorValor)
        {
            var quantidade = Arredondamento.Arred3(etiqueta.Valor / precoBase);
            if (quantidade <= 0m || quantidade > QuantidadeMaxima)
            {
                var unidade = produto.Fracionavel ? produto.Unidade : UnidadeEtiqueta;
                throw new RegraNegocioException(
                    $"Etiqueta de balança: {etiqueta.Texto} a R$ {NumeroBr.Preco(precoBase)}/{unidade} dá {NumeroBr.Quantidade(quantidade)} {unidade}, fora de 0,001 a 9.999,999.");
            }
        }
        else
        {
            ValidarQuantidade(etiqueta.Valor, fracionavel: true);
        }
    }

    private ItemVenda IncluirEtiqueta(ProdutoResolvido resolvido, EtiquetaLida etiqueta, DateTimeOffset agora, LoteItem? lote)
    {
        ArgumentNullException.ThrowIfNull(resolvido);
        ArgumentNullException.ThrowIfNull(etiqueta);
        ExigirStatus(StatusVenda.EmAndamento, "incluir itens");
        var produto = resolvido.Produto;
        if (lote is not null && RegrasLote.MotivoTexto(lote.Codigo) is { } motivoLote)
        {
            throw new RegraNegocioException(motivoLote);
        }

        ValidarEtiqueta(produto, etiqueta, _produtos.TryGetValue(produto.Id, out var anterior) ? anterior.Produto : null);
        var totalAntes = Total;
        var registrado = Registrar(produto, agora);
        var precoBase = registrado.Produto.PrecoBase;
        var unidade = produto.Fracionavel ? produto.Unidade : UnidadeEtiqueta;
        decimal quantidade;
        decimal valorBruto;
        string origemPreco;
        if (etiqueta.PorValor)
        {
            quantidade = Arredondamento.Arred3(etiqueta.Valor / precoBase);
            valorBruto = etiqueta.Valor;
            origemPreco = OrigemPreco.Balanca;
        }
        else
        {
            quantidade = etiqueta.Valor;
            valorBruto = ValorBrutoValido(quantidade, precoBase);
            origemPreco = registrado.Produto.Precos?.PrecoVendaLoja is not null ? OrigemPreco.Loja : OrigemPreco.Varejo;
        }

        ExigirEspacoItens(1);
        var item = new ItemVenda(
            id: IdGerador.Novo(),
            sequencia: ProximaSequencia(),
            produtoId: produto.Id,
            codigoLido: etiqueta.Codigo,
            codigoBarrasId: null,
            descricao: produto.Descricao,
            unidade: unidade,
            fracionavel: true,
            quantidade: quantidade,
            precoTabela: precoBase,
            precoUnitario: precoBase,
            origemPreco: origemPreco,
            valorBruto: valorBruto,
            descontoItem: 0m,
            incluidoEm: agora,
            origemEntrada: OrigemEntradaItem.Etiqueta,
            lote: lote)
        {
            PrecoVarejo = precoBase,
        };
        _itens.Add(item);
        AbaterDescontadosPelosDevidos(item, 0m);
        Recalcular(ajustarDescontoTotalAoTeto: true, promocoes: ModoPromocoes.Agora);
        ExigirTotalNaoReduzidoComPagamento(totalAntes, "incluir itens");
        return item;
    }

    /// <summary>
    /// O produto do item é pesável (10.10, regra 5) pelo snapshot da primeira inclusão: o <c>F3</c> que aumenta a linha é
    /// peso digitado (regra 6). A linha da etiqueta não muda de quantidade (regra 7) e o combo e o casco não são pesáveis.
    /// </summary>
    public bool Pesavel(ItemVenda item)
    {
        ArgumentNullException.ThrowIfNull(item);
        return !item.EhEtiqueta && !item.EhKit && !item.EhCasco
            && _produtos.TryGetValue(item.ProdutoId, out var registrado) && registrado.Produto.Pesavel;
    }

    private ItemVenda AdicionarItemInterno(
        ProdutoResolvido resolvido,
        decimal multiplicador,
        string? codigoLido,
        DateTimeOffset agora,
        bool agrupar,
        string? origemEntrada,
        IReadOnlyCollection<Guid>? complementos,
        PrecoDigitado? precoDigitado,
        bool liberaSemPreco,
        LoteItem? lote,
        DadosItemOrcamento? orcamento = null)
    {
        ArgumentNullException.ThrowIfNull(resolvido);
        ExigirStatus(StatusVenda.EmAndamento, "incluir itens");
        if (orcamento is not null && (Orcamento is null || (precoDigitado is not null && orcamento.MantemPreco)))
        {
            // O item do orçamento entra pelo orçamento ligado à venda (F3-B63), com o preço dele ou o do cadastro; o preço
            // digitado só no do orçamento vencido (F3-B74: o diálogo do preço, como na leitura normal).
            throw new InvalidOperationException("O item do orçamento entra com o orçamento ligado à venda e, com o preço dele, sem preço digitado.");
        }

        var produto = resolvido.Produto;
        // F3-B74 (PDV 24.1): o preço do orçamento válido é o preço do item, também no que pede o preço no caixa (o genérico
        // e o "Solicita preço PDV", de cadastro zero): o orçamento já tem o preço que o diálogo pediria.
        var precoDoOrcamento = orcamento is { MantemPreco: true, PrecoUnitario: > 0m } comPreco ? comPreco.PrecoUnitario : (decimal?)null;
        if (lote is not null && RegrasLote.MotivoTexto(lote.Codigo) is { } motivoLote)
        {
            throw new RegraNegocioException(motivoLote);
        }

        if (precoDigitado is null && precoDoOrcamento is null)
        {
            ValidarVendavel(produto);
        }
        else if (precoDigitado is null)
        {
            ValidarComponente(produto);
        }
        else
        {
            // O preço vem do diálogo (10.4): o produto de preço zero (o genérico típico) entra com o digitado. O de preço
            // zero sem as marcas também, como o "Solicita preço PDV", quando o operador tem pdv.venda.alterar_preco (10.1).
            ValidarComponente(produto);
            if (!PedePreco(produto, liberaSemPreco))
            {
                if (produto.PrecoBase <= 0m)
                {
                    ValidarVendavel(produto);
                }

                throw new RegraNegocioException($"{produto.Descricao} não pede preço no caixa: o preço é o do cadastro.");
            }

            _ = RegrasPrecoManual.ValidarPreco(precoDigitado.Preco);
            if (precoDigitado.Descricao is not null && !produto.Generico)
            {
                throw new RegraNegocioException("Só o produto genérico tem a descrição digitada no caixa.");
            }
        }

        if (produto.EhKit)
        {
            throw new RegraNegocioException($"{produto.Descricao} é um combo: inclua pelo código do combo (Montar combo).");
        }

        if (resolvido.Fator <= 0m)
        {
            throw new RegraNegocioException("Embalagem com fator inválido — procure o gerente.");
        }

        if (resolvido.PrecoEmbalagem is { } pe && (pe <= 0m || !Arredondamento.CabeEm(pe, Arredondamento.CasasPreco)))
        {
            throw new RegraNegocioException("Preço da embalagem inválido — procure o gerente.");
        }

        // A escolha é conferida contra o produto lido agora (o mesmo que o diálogo mostrou), e cada unidade do item leva
        // as mesmas opções (F3-Q4): o adicional soma por unidade ao preço (a camada de acréscimos do item). O preço e a
        // baixa de cada opção saem do snapshot quando ele já a tem (a opção da primeira inclusão, como o preço do item):
        // uma opção alterada por um pull no meio da venda não mistura o preço novo com a baixa antiga na mesma linha.
        var snapshot = _produtos.TryGetValue(produto.Id, out var anterior) ? anterior.Produto.GruposComplementos : null;
        var escolhidos = complementos is null
            ? []
            : RegrasComplementos.Linhas(RegrasComplementos.DoSnapshot(RegrasComplementos.Conferir(produto, complementos), snapshot));
        var acrescimo = RegrasComplementos.Adicional(escolhidos);
        var quantidade = resolvido.Fator * multiplicador;
        ValidarQuantidade(quantidade, produto.Fracionavel);
        _ = ValorBrutoValido(quantidade, (precoDigitado?.Preco ?? precoDoOrcamento ?? produto.PrecoBase) + acrescimo);
        var totalAntes = Total;
        var registrado = Registrar(produto, agora, resolvido.Embalagem);
        if (precoDigitado is not null)
        {
            return IncluirComPrecoDigitado(
                resolvido, registrado, quantidade, codigoLido, agora, origemEntrada, escolhidos, acrescimo, precoDigitado, totalAntes, lote, orcamento);
        }

        // O fardo também segue o snapshot: o preço do fardo da primeira inclusão (mesmo código e mesmo fator).
        var embalagem = resolvido.Embalagem is { } lida
            ? registrado.Produto.Precos?.Embalagens?.FirstOrDefault(e => e.CodigoBarrasId == lida.CodigoBarrasId && e.Fator == lida.Fator) ?? lida
            : null;

        if (agrupar && !produto.Fracionavel)
        {
            var existente = _itens.LastOrDefault(i =>
                !i.Cancelado
                && i.ProdutoId == produto.Id
                && i.CodigoBarrasId == resolvido.CodigoBarrasId
                && !i.EhKit
                && !i.EhCasco
                && OrigemPreco.Recalculavel(i.OrigemPreco)
                && i.Orcamento is null
                && i.DescontoItem == 0m
                && !i.Gelado
                && RegrasComplementos.Mesmos(i.Complementos, escolhidos)
                && Equals(i.Lote, lote)
                && !i.EhEtiqueta);
            if (existente is not null)
            {
                var novaQuantidade = existente.Quantidade + quantidade;
                ValidarQuantidade(novaQuantidade, existente.Fracionavel);
                var devidosAntes = CascosDevidos(existente);
                existente.Quantidade = novaQuantidade;
                existente.ValorBruto = ValorBrutoValido(novaQuantidade, existente.PrecoUnitario);
                AbaterDescontadosPelosDevidos(existente, devidosAntes);
                Recalcular(ajustarDescontoTotalAoTeto: true, promocoes: ModoPromocoes.Agora);
                ExigirTotalNaoReduzidoComPagamento(totalAntes, "incluir itens");
                return existente;
            }
        }

        ExigirEspacoItens(1);
        // F3-B63: o item do orçamento válido começa no preço dele (o recálculo aplica a regra da linha do orçamento).
        var precoInicial = (orcamento is { MantemPreco: true } o ? o.PrecoUnitario : registrado.Produto.PrecoBase) + acrescimo;
        var item = new ItemVenda(
            id: IdGerador.Novo(),
            sequencia: ProximaSequencia(),
            produtoId: produto.Id,
            codigoLido: codigoLido,
            codigoBarrasId: resolvido.CodigoBarrasId,
            descricao: produto.Descricao,
            unidade: produto.Unidade,
            fracionavel: produto.Fracionavel,
            quantidade: quantidade,
            precoTabela: precoInicial,
            precoUnitario: precoInicial,
            origemPreco: orcamento is { MantemPreco: true } ? OrigemPreco.Orcamento
                : registrado.Produto.Precos?.PrecoVendaLoja is not null ? OrigemPreco.Loja : OrigemPreco.Varejo,
            valorBruto: ValorBrutoValido(quantidade, precoInicial),
            descontoItem: 0m,
            incluidoEm: agora,
            origemEntrada: origemEntrada,
            complementos: escolhidos,
            lote: lote,
            orcamento: orcamento)
        {
            Embalagem = embalagem,
            PrecoVarejo = registrado.Produto.PrecoBase,
        };
        _itens.Add(item);
        AbaterDescontadosPelosDevidos(item, 0m);
        Recalcular(ajustarDescontoTotalAoTeto: true, promocoes: ModoPromocoes.Agora);
        ExigirTotalNaoReduzidoComPagamento(totalAntes, "incluir itens");
        return item;
    }

    /// <summary>
    /// A linha do preço digitado (10.4): sempre uma linha nova (o preço manual não agrupa nem é recalculado pelo atacado ou
    /// pelo mix, 11.3.1), com o preço digitado + os adicionais por unidade no <c>preco_unitario</c> e no <c>preco_tabela</c>.
    /// A embalagem lida fica só para a recuperação reconhecer a linha: o preço é o digitado, por unidade do produto.
    /// </summary>
    private ItemVenda IncluirComPrecoDigitado(
        ProdutoResolvido resolvido,
        ProdutoRegistrado registrado,
        decimal quantidade,
        string? codigoLido,
        DateTimeOffset agora,
        string? origemEntrada,
        IReadOnlyList<ComplementoItem> escolhidos,
        decimal acrescimo,
        PrecoDigitado precoDigitado,
        decimal totalAntes,
        LoteItem? lote,
        DadosItemOrcamento? orcamento)
    {
        var produto = resolvido.Produto;
        var descricao = precoDigitado.Descricao is { } d ? RegrasPrecoManual.DescricaoGenerico(d) : produto.Descricao;
        var preco = precoDigitado.Preco + acrescimo;
        ExigirEspacoItens(1);
        var item = new ItemVenda(
            id: IdGerador.Novo(),
            sequencia: ProximaSequencia(),
            produtoId: produto.Id,
            codigoLido: codigoLido,
            codigoBarrasId: resolvido.CodigoBarrasId,
            descricao: descricao,
            unidade: produto.Unidade,
            fracionavel: produto.Fracionavel,
            quantidade: quantidade,
            precoTabela: preco,
            precoUnitario: preco,
            origemPreco: OrigemPreco.Manual,
            valorBruto: ValorBrutoValido(quantidade, preco),
            descontoItem: 0m,
            incluidoEm: agora,
            origemEntrada: origemEntrada,
            complementos: escolhidos,
            lote: lote,
            // O item do orçamento vencido (F3-B74): o preço do diálogo e só o vínculo (sem o desconto do orçamento).
            orcamento: orcamento)
        {
            Embalagem = resolvido.Embalagem is { } lida
                ? registrado.Produto.Precos?.Embalagens?.FirstOrDefault(e => e.CodigoBarrasId == lida.CodigoBarrasId) ?? lida
                : null,
        };
        _itens.Add(item);
        AbaterDescontadosPelosDevidos(item, 0m);
        Recalcular(ajustarDescontoTotalAoTeto: true, promocoes: ModoPromocoes.Agora);
        ExigirTotalNaoReduzidoComPagamento(totalAntes, "incluir itens");
        return item;
    }

    /// <summary>
    /// Inclui um combo (kit, PDV 10.9.1): uma linha por posição com o produto escolhido, <c>quantidade =
    /// kit_quantidade × quantidade da posição</c> e o preço do combo (regra 11.3 do kit + acréscimos das alternativas)
    /// rateado pelo preço de varejo dos componentes escolhidos.
    /// </summary>
    /// <param name="escolhas">Índice da opção escolhida em cada posição (0 = padrão), na ordem de <see cref="ComboResolvido.Posicoes"/>.</param>
    /// <param name="orcamento">
    /// O item do orçamento importado que é este combo (F3-B74; PDV 24.1), com a quantidade dele: com o preço do orçamento,
    /// o valor do combo é o <c>valor_total</c> do item do orçamento (o preço do kit dele já com o desconto do item) mais os
    /// acréscimos das alternativas escolhidas na hora, rateado como sempre; vencido, o preço do cadastro. Cada linha leva o
    /// vínculo (o <c>item_orcamento_id</c>), e a parcela do total conta o combo uma vez.
    /// </param>
    public IReadOnlyList<ItemVenda> AdicionarCombo(
        ComboResolvido combo,
        IReadOnlyList<int> escolhas,
        decimal quantidadeCombos,
        string? codigoLido,
        DateTimeOffset agora,
        string? origemEntrada = null,
        DadosItemOrcamento? orcamento = null) =>
        Atomico(() => AdicionarComboInterno(combo, escolhas, quantidadeCombos, codigoLido, agora, origemEntrada, orcamento));

    private IReadOnlyList<ItemVenda> AdicionarComboInterno(
        ComboResolvido combo,
        IReadOnlyList<int> escolhas,
        decimal quantidadeCombos,
        string? codigoLido,
        DateTimeOffset agora,
        string? origemEntrada,
        DadosItemOrcamento? orcamento = null)
    {
        ArgumentNullException.ThrowIfNull(combo);
        ArgumentNullException.ThrowIfNull(escolhas);
        ExigirStatus(StatusVenda.EmAndamento, "incluir itens");
        if (orcamento is not null && (Orcamento is null || quantidadeCombos != orcamento.Quantidade))
        {
            throw new InvalidOperationException("O combo do orçamento entra com o orçamento ligado à venda e na quantidade dele.");
        }

        var kit = combo.Kit;
        ValidarVendavel(kit);
        if (!kit.EhKit || combo.Posicoes.Count == 0)
        {
            throw new RegraNegocioException($"{kit.Descricao} não tem composição de combo — procure o gerente.");
        }

        if (escolhas.Count != combo.Posicoes.Count)
        {
            throw new ArgumentException("Uma escolha por posição do combo.", nameof(escolhas));
        }

        ValidarQuantidade(quantidadeCombos, fracionavel: false);
        ExigirEspacoItens(combo.Posicoes.Count);

        var opcoes = new List<OpcaoCombo>();
        for (var i = 0; i < combo.Posicoes.Count; i++)
        {
            var posicao = combo.Posicoes[i];
            var indice = escolhas[i];
            if (indice < 0 || indice >= posicao.Opcoes.Count)
            {
                throw new RegraNegocioException($"Escolha uma opção para \"{posicao.Rotulo}\".");
            }

            var opcao = posicao.Opcoes[indice];
            if (!opcao.Disponivel)
            {
                throw new RegraNegocioException($"{opcao.Produto.Descricao} indisponível{(opcao.Motivo is null ? string.Empty : $" ({opcao.Motivo})")}.");
            }

            ValidarComponente(opcao.Produto);
            if (opcao.Produto.EhKit)
            {
                throw new RegraNegocioException("Combo dentro de combo não é permitido — procure o gerente.");
            }

            if (MotivoComponenteProibido(opcao.Produto) is { } motivo)
            {
                throw new RegraNegocioException($"{opcao.Produto.Descricao}: {motivo} — procure o gerente.");
            }

            if (opcao.Acrescimo < 0m || !Arredondamento.CabeEm(opcao.Acrescimo, Arredondamento.CasasPreco))
            {
                throw new RegraNegocioException("Acréscimo da alternativa inválido — procure o gerente.");
            }

            opcoes.Add(opcao);
        }

        decimal precoUnitarioCombo;
        decimal valorGrupo;
        if (orcamento is { MantemPreco: true, ValorTotal: > 0m } doOrcamento)
        {
            valorGrupo = doOrcamento.ValorTotal + Arredondamento.Arred2(quantidadeCombos * opcoes.Sum(o => o.Acrescimo));
            precoUnitarioCombo = Arredondamento.Arred4(valorGrupo / quantidadeCombos);
        }
        else
        {
            precoUnitarioCombo = PrecoKit(kit, agora) + opcoes.Sum(o => o.Acrescimo);
            valorGrupo = Arredondamento.Arred2(quantidadeCombos * precoUnitarioCombo);
        }

        var quantidades = combo.Posicoes.Select(p => quantidadeCombos * p.Quantidade).ToList();
        for (var i = 0; i < quantidades.Count; i++)
        {
            ValidarQuantidade(quantidades[i], opcoes[i].Produto.Fracionavel);
        }

        var valores = RateioCombo.Distribuir(
            valorGrupo,
            opcoes.Select((o, i) => new PesoComponente(o.Produto.PrecoBase * quantidades[i], quantidades[i])).ToList());

        var totalAntes = Total;
        var grupoId = IdGerador.Novo();
        var linhas = new List<ItemVenda>();
        for (var i = 0; i < opcoes.Count; i++)
        {
            var opcao = opcoes[i];

            // A linha do combo não é recalculada, mas o snapshot do componente vale para a recuperação e para uma
            // inclusão avulsa posterior do mesmo produto (primeira inclusão, 11.3).
            Registrar(opcao.Produto, agora);
            var precoUnitario = Arredondamento.Arred4(valores[i] / quantidades[i]);
            var linha = new ItemVenda(
                id: IdGerador.Novo(),
                sequencia: ProximaSequencia(),
                produtoId: opcao.Produto.Id,
                codigoLido: codigoLido,
                codigoBarrasId: null,
                descricao: opcao.Produto.Descricao,
                unidade: opcao.Produto.Unidade,
                fracionavel: opcao.Produto.Fracionavel,
                quantidade: quantidades[i],
                precoTabela: precoUnitario,
                precoUnitario: precoUnitario,
                origemPreco: OrigemPreco.KitRateio,
                valorBruto: valores[i],
                descontoItem: 0m,
                incluidoEm: agora,
                origemEntrada: origemEntrada,
                kit: new DadosKit(
                    grupoId, kit.Id, kit.Descricao, quantidadeCombos, precoUnitarioCombo,
                    combo.Posicoes[i].ComponenteId, opcao.AlternativaId, opcao.Acrescimo),
                orcamento: orcamento)
            {
                PrecoVarejo = opcao.Produto.PrecoBase,
            };
            _itens.Add(linha);
            linhas.Add(linha);
        }

        Recalcular(ajustarDescontoTotalAoTeto: true, promocoes: ModoPromocoes.Agora);
        ExigirTotalNaoReduzidoComPagamento(totalAntes, "incluir itens");
        return linhas;
    }

    /// <summary>
    /// Preço de 1 combo sem acréscimos (10.9.1): varejo/loja/promocional do kit no instante <paramref name="agora"/> (o
    /// relógio corrigido, 30.5). O diálogo Montar combo usa a mesma função e o mesmo relógio da inclusão.
    /// </summary>
    public static decimal PrecoKit(ProdutoVenda kit, DateTimeOffset agora)
    {
        ArgumentNullException.ThrowIfNull(kit);
        return MotorPreco.PrecoSemQuantidade(kit, kit.Precos?.PromocaoVigenteEm(agora) == true).Preco;
    }

    /// <summary>Linhas (não canceladas, salvo <paramref name="incluirCanceladas"/>) do mesmo combo vendido.</summary>
    public IReadOnlyList<ItemVenda> LinhasDoCombo(Guid kitGrupoId, bool incluirCanceladas = false) =>
        _itens.Where(i => i.Kit?.GrupoId == kitGrupoId && (incluirCanceladas || !i.Cancelado)).OrderBy(i => i.Sequencia).ToList();

    /// <summary>
    /// Altera a quantidade do item. O desconto do item fica em R$; ao diminuir a quantidade o % de desconto sobe e é
    /// validado de novo contra o limite do operador (PDV 12.3: "após cada desconto").
    /// </summary>
    /// <param name="pesoDigitado">
    /// O aumento da linha pesável pelo teclado (o <c>F3</c> e a janela do item; 10.10, regra 6; F3-B21): a linha passa a
    /// <c>peso_digitado = true</c> e, com a liberação do supervisor, ganha a linha <c>peso_manual</c>. Diminuir é o
    /// cancelamento parcial (13.1), sem ele.
    /// </param>
    public void AlterarQuantidade(int sequencia, decimal quantidade, decimal limiteOperadorPct, AutorizacaoPeso? pesoDigitado = null) => Atomico(() =>
    {
        ExigirStatus(StatusVenda.EmAndamento, "alterar quantidade");
        var item = ObterItemAtivo(sequencia);
        if (item.EhEtiqueta)
        {
            throw new RegraNegocioException(MensagemQuantidadeEtiqueta);
        }

        if (pesoDigitado is not null && (!Pesavel(item) || quantidade <= item.Quantidade))
        {
            throw new RegraNegocioException("O peso digitado vale só para aumentar a linha do produto pesável.");
        }

        if (item.EhKit)
        {
            throw new RegraNegocioException("Item de combo: para mudar a quantidade, cancele o combo e inclua de novo.");
        }

        if (item.EhCasco)
        {
            throw new RegraNegocioException("Item de casco: informe os cascos trazidos no item do produto cheio.");
        }

        // F3-B74: o item do orçamento sem preço no cadastro (o genérico, o "Solicita preço PDV" e o de preço zero sem as
        // marcas, o mesmo critério da inclusão com a liberação do sem preço) tem só o preço do orçamento, até a quantidade
        // dele: o cadastro não tem preço para o que passar (as unidades a mais sairiam a R$ 0,00).
        if (item.Orcamento is { MantemPreco: true } doOrcamento && quantidade > doOrcamento.Quantidade
            && _produtos.TryGetValue(item.ProdutoId, out var doItem) && PedePreco(doItem.Produto, liberaSemPreco: true))
        {
            throw new RegraNegocioException(
                $"{item.Descricao}: o preço é o do orçamento até a quantidade dele; inclua o que passar pela leitura normal.");
        }

        ValidarQuantidade(quantidade, item.Fracionavel);
        ExigirMultiploDoFator(item, quantidade, "A quantidade");
        var novoBruto = ValorBrutoValido(quantidade, item.PrecoUnitario);
        if (novoBruto < item.ValorBruto)
        {
            ExigirSemPagamentos("diminuir a quantidade");
        }

        // A promoção é refeita com a quantidade nova: só o desconto do operador precisa caber.
        if (item.DescontoItem + (ReavaliaPromocoes ? 0m : item.DescontoPromocao) >= novoBruto)
        {
            throw new RegraNegocioException("O desconto do item ficaria maior que o novo valor. Remova o desconto antes.");
        }

        var totalAntes = Total;
        var antes = MedirLimite(item);
        var aumentou = quantidade > item.Quantidade;
        var devidosAntes = CascosDevidos(item);
        item.Quantidade = quantidade;
        item.ValorBruto = novoBruto;
        LimitarCascosAoDevido(item);
        AbaterDescontadosPelosDevidos(item, devidosAntes);
        Recalcular(ajustarDescontoTotalAoTeto: aumentou, promocoes: aumentou ? ModoPromocoes.Agora : ModoPromocoes.UltimaInclusao,
            limiteConferidoDepois: !aumentou);
        ExigirTotalNaoReduzidoComPagamento(totalAntes, "alterar a quantidade");
        ExigirLimiteMantido(antes, item, limiteOperadorPct, "diminuir a quantidade");
        if (pesoDigitado is not null)
        {
            if (pesoDigitado.Liberacao is { Motivo: var motivo } && string.IsNullOrWhiteSpace(motivo))
            {
                throw new RegraNegocioException("Informe o motivo da liberação do peso digitado.");
            }

            item.PesoDigitado = true;
            if (pesoDigitado.Liberacao is { } liberacao)
            {
                RegistrarLiberacao(liberacao, AcaoLiberacao.PesoManual, item.Id, null);
            }
        }
    });

    /// <summary>A linha da etiqueta de balança não muda de quantidade (10.10, regra 7).</summary>
    public const string MensagemQuantidadeEtiqueta = "A quantidade é a da etiqueta: cancele o item e bipe de novo.";

    /// <summary>Tecla "+"/"−" sozinha: soma ou tira 1 (um fardo, na embalagem) do último item (não vale para itens fracionados).</summary>
    public ItemVenda IncrementarUltimoItem(int delta, decimal limiteOperadorPct)
    {
        if (delta is not (1 or -1))
        {
            throw new ArgumentOutOfRangeException(nameof(delta));
        }

        // O casco cobrado entra logo depois do cheio: "+"/"−" vale para o produto, não para o casco.
        var ultimo = ItensAtivos.LastOrDefault(i => !i.EhCasco) ?? throw new RegraNegocioException("Não há item para alterar a quantidade.");
        if (ultimo.EhEtiqueta)
        {
            throw new RegraNegocioException(MensagemQuantidadeEtiqueta);
        }

        if (ultimo.Fracionavel)
        {
            throw new RegraNegocioException("Item vendido por peso/medida: use F3 para informar a quantidade.");
        }

        var passo = ultimo.Embalagem?.Fator ?? 1m;
        var nova = ultimo.Quantidade + (delta * passo);
        if (nova < passo)
        {
            throw new RegraNegocioException("A quantidade não pode ficar abaixo de 1. Use F4 para remover o item.");
        }

        AlterarQuantidade(ultimo.Sequencia, nova, limiteOperadorPct);
        return ultimo;
    }

    /// <summary>A linha do casco cobrado não se cancela sozinha (F4; PDV 10.12, 13.1).</summary>
    public const string MensagemCascoPeloItemCheio = "Item de casco: informe os cascos trazidos no item do produto cheio (F3 nele e Enter pergunta de novo).";

    /// <summary>
    /// Cancela o item (PDV 13.1): a linha fica gravada como cancelada. Com <paramref name="quantidade"/> menor que a
    /// do item, cancela a linha original e cria outra com o restante (rastreabilidade); devolve a nova linha.
    /// Linha de combo cancela o combo inteiro (10.9.1); item cheio cancela o casco cobrado ligado a ele (10.12);
    /// a linha do casco não se cancela sozinha.
    /// </summary>
    public ItemVenda? CancelarItem(
        int sequencia,
        Guid operadorId,
        DateTimeOffset agora,
        decimal limiteOperadorPct,
        decimal? quantidade = null,
        string? motivo = null,
        Guid? autorizadoPorId = null) =>
        Atomico(() => CancelarItemInterno(sequencia, operadorId, agora, limiteOperadorPct, quantidade, motivo, autorizadoPorId));

    private ItemVenda? CancelarItemInterno(
        int sequencia,
        Guid operadorId,
        DateTimeOffset agora,
        decimal limiteOperadorPct,
        decimal? quantidade,
        string? motivo,
        Guid? autorizadoPorId)
    {
        ExigirStatus(StatusVenda.EmAndamento, "cancelar itens");
        var item = ObterItemAtivo(sequencia);
        ExigirSemPagamentos("cancelar itens");
        if (motivo is { Length: > 255 })
        {
            throw new RegraNegocioException("O motivo deve ter até 255 caracteres.");
        }

        if (item.EhCasco)
        {
            // Nem inteiro nem em parte (0.14.1, decisão 121): sem a linha, a venda entregaria o casco sem cobrar e sem anotar
            // vazio nenhum. O casco sai pelo item cheio (os cascos trazidos, ou o cancelamento dele).
            throw new RegraNegocioException(MensagemCascoPeloItemCheio);
        }

        if (item.Kit is { } kit)
        {
            if (quantidade is { } qk && qk != item.Quantidade)
            {
                throw new RegraNegocioException("Item de combo: o cancelamento é do combo inteiro (todas as linhas).");
            }

            var antesKit = MedirLimite(null);
            foreach (var linha in LinhasDoCombo(kit.GrupoId))
            {
                MarcarCancelado(linha, operadorId, agora, motivo, autorizadoPorId);
            }

            DesvincularOrcamentoDaVendaVazia();
            Recalcular(limiteConferidoDepois: true);
            ExigirLimiteMantido(antesKit, null, limiteOperadorPct, "cancelar o combo");
            return null;
        }

        ItemVenda? restante = null;
        if (quantidade is { } q && q != item.Quantidade)
        {
            ValidarQuantidade(q, item.Fracionavel);
            if (q > item.Quantidade)
            {
                throw new RegraNegocioException($"O item {sequencia} tem só {NumeroBr.Quantidade(item.Quantidade)} {item.Unidade}.");
            }

            if (item.EhEtiqueta)
            {
                throw new RegraNegocioException("A linha da etiqueta de balança se cancela inteira: deixe a quantidade em branco.");
            }

            ExigirMultiploDoFator(item, q, "O cancelamento parcial");
            // O desconto que veio do orçamento (F3-B63; D258) não impede: o restante leva o vínculo, e o recálculo refaz a
            // parte dele na proporção da quantidade que ficou. Só o do operador precisa sair antes.
            if (item.DescontoNoLimite > 0m || (item.DescontoPromocao > 0m && !ReavaliaPromocoes))
            {
                throw new RegraNegocioException("Item com desconto: remova o desconto antes do cancelamento parcial.");
            }

            var sobra = item.Quantidade - q;
            var brutoSobra = ValorBrutoValido(sobra, item.PrecoUnitario);
            restante = new ItemVenda(
                id: IdGerador.Novo(),
                sequencia: ProximaSequencia(),
                produtoId: item.ProdutoId,
                codigoLido: item.CodigoLido,
                codigoBarrasId: item.CodigoBarrasId,
                descricao: item.Descricao,
                unidade: item.Unidade,
                fracionavel: item.Fracionavel,
                quantidade: sobra,
                precoTabela: item.PrecoTabela,
                precoUnitario: item.PrecoUnitario,
                origemPreco: item.OrigemPreco,
                valorBruto: brutoSobra,
                descontoItem: 0m,
                // O que sobra foi incluído com a linha cancelada: cancelar não avança a hora das promoções (SYNC 16.2; F3-B36).
                incluidoEm: item.IncluidoEm,
                origemEntrada: item.OrigemEntrada,
                pesoDigitado: item.PesoDigitado,
                grupoPrecoQuantidadeId: item.GrupoPrecoQuantidadeId,
                quantidadeReferenciaPreco: item.QuantidadeReferenciaPreco,
                complementos: RegrasComplementos.Copiar(item.Complementos),
                acrescimoGelada: item.AcrescimoGelada,
                lote: item.Lote,
                // A linha do orçamento continua dele (o item_orcamento_id, o preço até a quantidade dele e a parte na
                // parcela do total, F3-B63): sem o vínculo, o restante sairia da proporção e da precificação do orçamento.
                orcamento: item.Orcamento)
            {
                Embalagem = item.Embalagem,
                PrecoVarejo = item.PrecoVarejo,
                LimiarPreco = item.LimiarPreco,
                NomeGrupoPreco = item.NomeGrupoPreco,
            };
        }

        var antes = MedirLimite(restante is null ? null : item);
        MarcarCancelado(item, operadorId, agora, motivo, autorizadoPorId);
        foreach (var casco in CascosDe(item))
        {
            // O restante (cancelamento parcial) pergunta os cascos de novo; a linha cancelada leva o casco junto.
            MarcarCancelado(casco, operadorId, agora, motivo ?? "Item do produto cheio cancelado", autorizadoPorId);
        }

        // O empréstimo em comodato (F3-B40) sai com o item cheio; o restante pergunta os cascos de novo.
        _cascosEmprestados.RemoveAll(e => e.ItemVendaId == item.Id);

        if (restante is not null)
        {
            _itens.Add(restante);
        }

        DesvincularOrcamentoDaVendaVazia();
        Recalcular(limiteConferidoDepois: true);
        ExigirLimiteMantido(antes, restante, limiteOperadorPct, "cancelar o item");
        return restante;
    }

    private static void MarcarCancelado(ItemVenda item, Guid operadorId, DateTimeOffset agora, string? motivo, Guid? autorizadoPorId)
    {
        item.Cancelado = true;
        item.CanceladoEm = agora;
        item.CanceladoPorId = operadorId;
        item.AutorizadoPorId = autorizadoPorId ?? item.AutorizadoPorId;
        item.MotivoCancelamento = motivo;
    }

    // ---------------------------------------------------------------- vasilhames (PDV 10.12)

    /// <summary>O item é de produto cheio retornável e precisa da pergunta "Cascos trazidos".</summary>
    public bool ExigeCascos(ItemVenda item)
    {
        ArgumentNullException.ThrowIfNull(item);
        return !item.Cancelado && !item.EhKit && !item.EhCasco
               && _produtos.TryGetValue(item.ProdutoId, out var p) && p.Produto.Retornavel;
    }

    /// <summary>
    /// Cascos devidos, cobrados (itens de casco ligados), emprestados em comodato (F3-B40) e trazidos (= devidos −
    /// cobrados − emprestados) de um item cheio.
    /// </summary>
    public SituacaoCascos Cascos(int sequenciaCheio)
    {
        var cheio = ObterItem(sequenciaCheio);
        var devidos = CascosDevidos(cheio);
        var cobrados = CascosDe(cheio).Sum(c => c.Quantidade);
        var emprestados = (EmprestadoDe(cheio)?.Quantidade ?? 0) + RepartirEmprestadosSemItem().PorCheio.GetValueOrDefault(cheio.Id);
        return new SituacaoCascos(devidos, cobrados, Math.Max(0m, devidos - cobrados - emprestados), emprestados);
    }

    /// <summary>O empréstimo em comodato do item cheio (F3-B40); nulo sem empréstimo.</summary>
    private CascoEmprestado? EmprestadoDe(ItemVenda cheio) => _cascosEmprestados.FirstOrDefault(c => c.ItemVendaId == cheio.Id);

    /// <summary>
    /// Os emprestados sem item (só a venda reidratada da nuvem: o payload não liga o casco ao item cheio) repartidos
    /// pelos itens cheios ativos do mesmo casco, na ordem da sequência e até os cascos não cobrados nem emprestados de
    /// cada um, para saírem dos trazidos do item (sem isso a venda recuperada os contaria como devolvidos e como
    /// emprestados). O que não couber em item nenhum (o cheio sem snapshot) fica na <c>Sobra</c>, pelo casco.
    /// </summary>
    private (Dictionary<Guid, decimal> PorCheio, Dictionary<Guid, decimal> Sobra) RepartirEmprestadosSemItem()
    {
        var porCheio = new Dictionary<Guid, decimal>();
        var sobra = new Dictionary<Guid, decimal>();
        foreach (var grupo in _cascosEmprestados.Where(e => e.ItemVendaId is null).GroupBy(e => e.ProdutoVasilhameId))
        {
            decimal resta = grupo.Sum(e => e.Quantidade);
            foreach (var cheio in ItensAtivos
                         .Where(i => ExigeCascos(i) && _produtos[i.ProdutoId].Produto.VasilhameProdutoId == grupo.Key)
                         .OrderBy(i => i.Sequencia))
            {
                var livres = CascosDevidos(cheio) - CascosDe(cheio).Sum(c => c.Quantidade) - (EmprestadoDe(cheio)?.Quantidade ?? 0);
                var parte = Math.Min(resta, Math.Max(0m, livres));
                if (parte > 0m)
                {
                    porCheio[cheio.Id] = parte;
                    resta -= parte;
                }

                if (resta <= 0m)
                {
                    break;
                }
            }

            if (resta > 0m)
            {
                sobra[grupo.Key] = resta;
            }
        }

        return (porCheio, sobra);
    }

    /// <summary>A recusa do empréstimo sem o cliente identificado (PDV 10.12; F3-B40).</summary>
    public const string MensagemComodatoSemCliente =
        "Para emprestar cascos, identifique o cliente cadastrado (F5): o comodato fica no nome dele.";

    /// <summary>A descrição do casco no snapshot da venda (o termo de empréstimo); o id quando o produto não está nele.</summary>
    public string DescricaoCasco(Guid produtoVasilhameId) =>
        _produtos.TryGetValue(produtoVasilhameId, out var p) ? p.Produto.Descricao : produtoVasilhameId.ToString();

    /// <summary>
    /// Registra os cascos trazidos para o item cheio (PDV 10.12): os faltantes viram um item do produto vasilhame ao
    /// preço do casco, ligado ao cheio por <c>vasilhame_item_origem_id</c>. Perguntar de novo (quantidade alterada)
    /// ajusta ou cancela o item de casco. Excedente (mais cascos que os devidos) é devolução avulsa, não entra aqui.
    /// <para>
    /// Comodato (PDV 10.12 [PDV-2]; Fase 3, F3-B40; D84): <paramref name="emprestados"/> dos faltantes o cliente leva
    /// emprestados, sem item (cobrados = faltantes − emprestados). Exige o cliente identificado e o casco com preço (o
    /// valor de referência do termo, e o casco cobrado se o cliente for trocado, D209). A chave, a permissão, o recurso da
    /// nuvem e o limite por cliente são do serviço; com a <paramref name="liberacao"/> do supervisor, a venda ganha a linha
    /// <c>comodato</c> de <c>liberacoes</c> e o empréstimo guarda o <paramref name="saldoLiberadoAte"/>. Responder de novo
    /// substitui o empréstimo do item (0 o desfaz).
    /// </para>
    /// </summary>
    public ItemVenda? RegistrarCascosTrazidos(
        int sequenciaCheio,
        decimal trazidos,
        ProdutoVenda casco,
        DateTimeOffset agora,
        int emprestados = 0,
        Liberacao? liberacao = null,
        int? saldoLiberadoAte = null) =>
        Atomico(() => RegistrarCascosInterno(sequenciaCheio, trazidos, casco, agora, emprestados, liberacao, saldoLiberadoAte));

    private ItemVenda? RegistrarCascosInterno(
        int sequenciaCheio,
        decimal trazidos,
        ProdutoVenda casco,
        DateTimeOffset agora,
        int emprestados = 0,
        Liberacao? liberacao = null,
        int? saldoLiberadoAte = null)
    {
        ArgumentNullException.ThrowIfNull(casco);
        ExigirStatus(StatusVenda.EmAndamento, "registrar cascos");
        var cheio = ObterItemAtivo(sequenciaCheio);
        if (!ExigeCascos(cheio))
        {
            throw new RegraNegocioException($"O item {sequenciaCheio} não é de produto retornável.");
        }

        if (_produtos[cheio.ProdutoId].Produto.VasilhameProdutoId != casco.Id)
        {
            throw new ArgumentException("O casco informado não é o do produto cheio.", nameof(casco));
        }

        var devidos = CascosDevidos(cheio);
        if (trazidos < 0m || decimal.Truncate(trazidos) != trazidos || trazidos > devidos)
        {
            throw new RegraNegocioException(
                $"Cascos trazidos: de 0 a {NumeroBr.Quantidade(devidos).Split(',')[0]}. Cascos a mais são devolução avulsa (F11 › Vasilhames).");
        }

        var totalAntes = Total;
        var faltantes = devidos - trazidos;
        if (emprestados < 0 || emprestados > faltantes)
        {
            throw new RegraNegocioException(
                $"Cascos emprestados: de 0 a {NumeroBr.Quantidade(faltantes).Split(',')[0]} (os que o cliente não trouxe).");
        }

        if (emprestados > 0 && ClienteId is null)
        {
            throw new RegraNegocioException(MensagemComodatoSemCliente);
        }

        var cobrados = faltantes - emprestados;
        if (faltantes > 0m && _cascosDescontados.FirstOrDefault(c => c.ProdutoVasilhameId == casco.Id) is { } descontado)
        {
            // Cobrar e descontar o mesmo casco na mesma venda (C11c): os vazios a mais já estão com o cliente aqui.
            throw new RegraNegocioException(
                $"{descontado.Quantidade} casco(s) {descontado.Descricao} já descontado(s) nesta venda: use-os como trazidos " +
                $"(informe até {NumeroBr.Quantidade(devidos).Split(',')[0]}) ou tire o desconto dos cascos (F11 › Vasilhames) antes de cobrar o casco.");
        }

        var existentes = CascosDe(cheio).ToList();
        ItemVenda? linhaCasco = null;
        if (cobrados > 0m && existentes.Count > 0)
        {
            linhaCasco = existentes[0];
            linhaCasco.Quantidade = cobrados;
            linhaCasco.ValorBruto = ValorBrutoValido(cobrados, linhaCasco.PrecoUnitario);
            existentes.RemoveAt(0);
        }
        else if (cobrados > 0m)
        {
            // Snapshot do casco (primeira inclusão, 11.3): a mesma regra das demais linhas.
            var registrado = Registrar(casco, agora);
            var produtoCasco = registrado.Produto;
            if (produtoCasco.PrecoBase <= 0m)
            {
                // Casco cobrado é um item; item de R$ 0,00 não entra (decisão 18).
                throw new RegraNegocioException(
                    $"Casco {casco.Descricao} sem preço: não é possível cobrar os cascos faltantes — procure o gerente.");
            }

            ValidarVendavel(produtoCasco);
            var preco = MotorPreco.PrecoSemQuantidade(produtoCasco, registrado.PromocaoVigente);
            ExigirEspacoItens(1);
            linhaCasco = new ItemVenda(
                id: IdGerador.Novo(),
                sequencia: ProximaSequencia(),
                produtoId: casco.Id,
                codigoLido: null,
                codigoBarrasId: null,
                descricao: casco.Descricao,
                unidade: casco.Unidade,
                fracionavel: false,
                quantidade: cobrados,
                precoTabela: preco.Preco,
                precoUnitario: preco.Preco,
                origemPreco: preco.Origem,
                valorBruto: ValorBrutoValido(cobrados, preco.Preco),
                descontoItem: 0m,
                incluidoEm: agora,
                vasilhameItemOrigemId: cheio.Id)
            {
                PrecoVarejo = produtoCasco.PrecoBase,
            };
            _itens.Add(linhaCasco);
        }

        foreach (var sobra in existentes)
        {
            MarcarCancelado(sobra, OperadorId, agora, emprestados > 0 ? "Cascos emprestados ao cliente" : "Cascos devolvidos pelo cliente", null);
        }

        RegistrarEmprestimo(cheio, casco, emprestados, agora, saldoLiberadoAte);
        Recalcular(ajustarDescontoTotalAoTeto: true);
        ExigirTotalNaoReduzidoComPagamento(totalAntes, "reduzir os cascos cobrados");
        if (liberacao is not null && emprestados > 0)
        {
            if (string.IsNullOrWhiteSpace(liberacao.Motivo) || liberacao.Motivo.Trim().Length > MotivoLiberacaoMaximo)
            {
                throw new RegraNegocioException($"Informe o motivo da liberação (até {MotivoLiberacaoMaximo} caracteres).");
            }

            // Por último: nada que ainda possa falhar vem depois (o Reverter também a desfaz).
            RegistrarLiberacao(liberacao, AcaoLiberacao.Comodato, cheio.Id, null);
        }

        return linhaCasco;
    }

    /// <summary>
    /// O empréstimo do item cheio (F3-B40): substitui o anterior (o mesmo id, o mesmo valor de referência e a liberação
    /// dele, se nenhuma nova veio); 0 o desfaz. O casco entra no snapshot da venda (a descrição do termo e o casco cobrado
    /// se o cliente for trocado depois de uma queda).
    /// </summary>
    private void RegistrarEmprestimo(ItemVenda cheio, ProdutoVenda casco, int emprestados, DateTimeOffset agora, int? saldoLiberadoAte)
    {
        var anterior = EmprestadoDe(cheio);
        if (anterior is not null)
        {
            _cascosEmprestados.Remove(anterior);
        }

        if (emprestados <= 0)
        {
            return;
        }

        if (emprestados > MaximoCascosDescontados)
        {
            throw new RegraNegocioException($"Cascos emprestados: até {MaximoCascosDescontados:N0} por item.");
        }

        var registrado = Registrar(casco, agora);
        var valor = anterior?.ValorReferencia ?? registrado.Produto.PrecoBase;
        if (valor <= 0m)
        {
            throw new RegraNegocioException(
                $"Casco {casco.Descricao} sem preço: não é possível emprestá-lo (o termo leva o valor de referência) — procure o gerente.");
        }

        _cascosEmprestados.Add(new CascoEmprestado(
            anterior?.Id ?? IdGerador.Novo(), cheio.Id, casco.Id, emprestados, valor, saldoLiberadoAte ?? anterior?.SaldoLiberadoAte));
        TeveCascosEmprestados = true;
        _cascosEmprestados.Sort((a, b) => a.ProdutoVasilhameId != b.ProdutoVasilhameId
            ? a.ProdutoVasilhameId.CompareTo(b.ProdutoVasilhameId)
            : a.Id.CompareTo(b.Id));
    }

    /// <summary>
    /// Trocar ou retirar o cliente (D209; F3-B40): os cascos emprestados voltam a cobrados — o item do casco ao preço dele —,
    /// com aviso. Só na venda em andamento (o pagamento já lançado contou com o total sem eles). Nada a fazer sem empréstimo.
    /// </summary>
    private void VoltarEmprestadosACobrados(DateTimeOffset agora)
    {
        if (_cascosEmprestados.Count == 0)
        {
            return;
        }

        if (Status != StatusVenda.EmAndamento)
        {
            throw new RegraNegocioException(
                $"{TotalEmprestados} casco(s) emprestado(s) ao cliente: volte aos itens (Esc) para trocar ou tirar o cliente (os cascos passam a cobrados).");
        }

        var totalAntes = Total;
        var quantos = TotalEmprestados;
        foreach (var emprestado in _cascosEmprestados.ToList())
        {
            var cheio = emprestado.ItemVendaId is { } id ? _itens.FirstOrDefault(i => i.Id == id && !i.Cancelado) : null;
            if (cheio is null || !_produtos.TryGetValue(emprestado.ProdutoVasilhameId, out var casco))
            {
                // O item cheio cancelado já levou o empréstimo; um que sobrou sem item não tem o que cobrar.
                _cascosEmprestados.Remove(emprestado);
                continue;
            }

            RegistrarCascosInterno(cheio.Sequencia, Cascos(cheio.Sequencia).Trazidos, casco.Produto, agora);
        }

        _avisos.Add(
            $"Cliente trocado ou retirado: {quantos} casco(s) emprestado(s) passaram a cobrados (+R$ {NumeroBr.Dinheiro(Math.Max(0m, Total - totalAntes))}). " +
            "Para emprestar ao novo cliente, responda os cascos do item de novo.");
    }

    /// <summary>
    /// Bloco <c>vasilhames</c> do <c>venda.finalizada</c> (sincronizacao.md 9.7): por casco, trazidos e cobrados. Os
    /// cascos descontados (C11c) somam nos trazidos (<c>devolvidos</c>): é por eles que a nuvem dá a entrada dos vazios.
    /// </summary>
    /// <remarks>
    /// Os emprestados em comodato (F3-B40) vão nos <c>emprestados</c>, com a pessoa (o cliente da venda): saem da conta dos
    /// trazidos. O empréstimo sem item cheio (a venda reidratada da nuvem) sai dos trazidos dos cheios do mesmo casco
    /// (<see cref="RepartirEmprestadosSemItem"/>), e o que não couber neles entra pelo casco.
    /// </remarks>
    public IReadOnlyList<ResumoVasilhame> ResumoVasilhames()
    {
        var resumo = new Dictionary<Guid, (decimal Devolvidos, decimal Vendidos, decimal Emprestados)>();
        var contados = new HashSet<Guid>();
        foreach (var cheio in ItensAtivos.Where(ExigeCascos))
        {
            var cascoId = _produtos[cheio.ProdutoId].Produto.VasilhameProdutoId!.Value;
            var situacao = Cascos(cheio.Sequencia);
            var atual = resumo.GetValueOrDefault(cascoId);
            resumo[cascoId] = (atual.Devolvidos + situacao.Trazidos, atual.Vendidos + situacao.Cobrados, atual.Emprestados + situacao.Emprestados);
            if (EmprestadoDe(cheio) is { } emprestado)
            {
                contados.Add(emprestado.Id);
            }
        }

        foreach (var casco in ItensAtivos.Where(i => i.EhCasco))
        {
            // Casco cobrado de um item cheio sem snapshot (venda antiga recuperada sem o produto no espelho).
            var cheio = _itens.FirstOrDefault(i => i.Id == casco.VasilhameItemOrigemId);
            if (cheio is null || !ExigeCascos(cheio))
            {
                var atual = resumo.GetValueOrDefault(casco.ProdutoId);
                resumo[casco.ProdutoId] = (atual.Devolvidos, atual.Vendidos + casco.Quantidade, atual.Emprestados);
            }
        }

        // O empréstimo de um item cheio sem snapshot (fora do primeiro laço) entra pelo casco.
        foreach (var emprestado in _cascosEmprestados.Where(e => !contados.Contains(e.Id) && e.ItemVendaId is not null
                                                                  && _itens.Any(i => i.Id == e.ItemVendaId && !i.Cancelado)))
        {
            var atual = resumo.GetValueOrDefault(emprestado.ProdutoVasilhameId);
            resumo[emprestado.ProdutoVasilhameId] = (atual.Devolvidos, atual.Vendidos, atual.Emprestados + emprestado.Quantidade);
        }

        // O empréstimo sem item (a venda reidratada): a parte repartida pelos cheios já veio no primeiro laço (fora dos
        // trazidos, por Cascos); a sobra, que não coube em item nenhum, entra pelo casco.
        foreach (var (cascoId, quantidade) in RepartirEmprestadosSemItem().Sobra)
        {
            var atual = resumo.GetValueOrDefault(cascoId);
            resumo[cascoId] = (atual.Devolvidos, atual.Vendidos, atual.Emprestados + quantidade);
        }

        foreach (var descontado in _cascosDescontados)
        {
            var atual = resumo.GetValueOrDefault(descontado.ProdutoVasilhameId);
            resumo[descontado.ProdutoVasilhameId] = (atual.Devolvidos + descontado.Quantidade, atual.Vendidos, atual.Emprestados);
        }

        return resumo
            .Where(r => r.Value.Devolvidos > 0m || r.Value.Vendidos > 0m || r.Value.Emprestados > 0m)
            .Select(r => new ResumoVasilhame(
                r.Key, r.Value.Devolvidos, r.Value.Vendidos, r.Value.Emprestados, r.Value.Emprestados > 0m ? ClienteId : null))
            .OrderBy(r => r.ProdutoVasilhameId)
            .ToList();
    }

    /// <summary>Quantidade aceita no desconto pelos cascos: inteira, de 0 (tira o desconto) a 9.999.</summary>
    public const int MaximoCascosDescontados = 9_999;

    public const string MensagemQuantidadeCascosDescontados =
        "Informe os cascos a descontar: de 0 (tira o desconto deste casco) a 9.999, sem fração.";

    /// <summary>
    /// Desconto na venda atual pelo valor do casco (PDV 10.12, devolução avulsa; O14 do dono; Fase 1C, C11c): o cliente
    /// trouxe <paramref name="quantidade"/> cascos vazios do <paramref name="casco"/> além dos devidos pela venda. Vale
    /// quantidade × preço do casco (o de varejo da 11.3, sem atacado, fixado na primeira vez) no <c>desconto_total</c> de
    /// origem <c>cliente</c>, fora do limite do operador, e os vazios entram pelo bloco <c>vasilhames</c>. A permissão e o
    /// teto sem supervisor são do serviço (README › decisão 56); com a <paramref name="liberacao"/>, a venda ganha a linha
    /// <c>desconto_cascos</c> de <c>liberacoes</c>. A quantidade substitui a anterior do mesmo casco; 0 tira o desconto
    /// dele. Recusa: venda sem item ou com pagamento, casco sem preço, o mesmo casco ainda cobrado ou emprestado em
    /// comodato num item cheio (os trazidos vêm antes) e o crédito que, somado ao desconto no total do operador, passaria do total da venda (cada item
    /// fica com ao menos R$ 0,01: o operador reduz o desconto dele, F6 › 4, ou registra o resto só como entrada dos vazios).
    /// </summary>
    /// <returns>O casco descontado; nulo quando a quantidade 0 tirou o desconto.</returns>
    public CascoDescontado? DescontarCascos(ProdutoVenda casco, int quantidade, DateTimeOffset agora, Liberacao? liberacao = null) =>
        Atomico<CascoDescontado?>(() =>
    {
        ArgumentNullException.ThrowIfNull(casco);
        ExigirStatus(StatusVenda.EmAndamento, "descontar cascos");
        if (casco.Tipo != TipoProduto.Vasilhame)
        {
            throw new RegraNegocioException($"{casco.Descricao} não é um casco vazio (produto do tipo vasilhame).");
        }

        if (quantidade is < 0 or > MaximoCascosDescontados)
        {
            throw new RegraNegocioException(MensagemQuantidadeCascosDescontados);
        }

        ExigirSemPagamentos("descontar cascos");
        var anterior = _cascosDescontados.FindIndex(c => c.ProdutoVasilhameId == casco.Id);
        if (quantidade == 0)
        {
            if (anterior < 0)
            {
                throw new RegraNegocioException($"Nenhum casco {casco.Descricao} descontado nesta venda.");
            }

            _cascosDescontados.RemoveAt(anterior);
            Recalcular();
            return null;
        }

        var ativos = ItensAtivos.ToList();
        if (ativos.Count == 0)
        {
            throw new RegraNegocioException("Inclua os itens da venda antes de descontar os cascos.");
        }

        var cobrados = ativos.Where(i => i.EhCasco && i.ProdutoId == casco.Id).Sum(i => i.Quantidade);
        if (cobrados > 0m)
        {
            throw new RegraNegocioException(
                $"{cobrados:0} casco(s) {casco.Descricao} cobrado(s) nesta venda: informe primeiro os cascos trazidos no item " +
                "(até não cobrar nenhum); o desconto é só para os cascos além dos devidos.");
        }

        // O emprestado em comodato (F3-B40) também é casco devido que o cliente não trouxe: descontar vazios do mesmo
        // casco seria dar o desconto e emprestar o mesmo casco na mesma venda (a trava da C11c, no sentido do empréstimo;
        // o inverso, emprestar com o casco descontado, o RegistrarCascosInterno já recusa).
        var emprestados = _cascosEmprestados
            .Where(e => e.ProdutoVasilhameId == casco.Id && (e.ItemVendaId is null || ativos.Any(i => i.Id == e.ItemVendaId)))
            .Sum(e => e.Quantidade);
        if (emprestados > 0)
        {
            throw new RegraNegocioException(
                $"{emprestados} casco(s) {casco.Descricao} emprestado(s) em comodato nesta venda: informe primeiro os cascos " +
                "trazidos no item (até não cobrar nem emprestar nenhum); o desconto é só para os cascos além dos devidos.");
        }

        var preco = PrecoCascoDescontado(casco, agora);
        if (preco <= 0m)
        {
            throw new RegraNegocioException(
                $"Casco {casco.Descricao} sem preço: não é possível descontar — registre só a entrada dos vazios ou procure o gerente.");
        }

        var descontado = new CascoDescontado(
            casco.Id, casco.Descricao, quantidade, preco, anterior >= 0 ? _cascosDescontados[anterior].RegistradoEm : agora);
        if (anterior >= 0)
        {
            _cascosDescontados[anterior] = descontado;
        }
        else
        {
            _cascosDescontados.Add(descontado);
            // A mesma ordem da venda recuperada (Restaurar): a do registro e, no mesmo instante, a do casco.
            _cascosDescontados.Sort((a, b) =>
                a.RegistradoEm != b.RegistradoEm ? a.RegistradoEm.CompareTo(b.RegistradoEm) : a.ProdutoVasilhameId.CompareTo(b.ProdutoVasilhameId));
        }

        var maximo = Rateio.DescontoMaximo(BasesRateio(ativos));
        if (DescontoCascos + _descontoTotalOperador > maximo)
        {
            // A ordem inversa (cascos antes, operador depois) é recusada no AplicarDescontoTotal; aqui também, para o
            // Recalcular não tirar em silêncio o desconto do operador (liberado ou não) com o crédito dos cascos.
            throw new RegraNegocioException(_descontoTotalOperador > 0m
                ? $"O desconto dos cascos (R$ {NumeroBr.Dinheiro(DescontoCascos)}) não cabe com o desconto no total de R$ " +
                  $"{NumeroBr.Dinheiro(_descontoTotalOperador)}: cabem até R$ {NumeroBr.Dinheiro(Math.Max(0m, maximo - _descontoTotalOperador))} " +
                  "em cascos. Reduza ou tire o desconto no total (F6 › 4) ou registre o resto só como entrada dos vazios."
                : $"O desconto dos cascos (R$ {NumeroBr.Dinheiro(DescontoCascos)}) passaria do total da venda (no máximo R$ " +
                  $"{NumeroBr.Dinheiro(Math.Max(0m, maximo))}): desconte menos cascos e registre o resto só como entrada dos vazios.");
        }

        Recalcular();
        if (liberacao is not null)
        {
            RegistrarLiberacao(liberacao, AcaoLiberacao.DescontoCascos, null, null);
        }

        return descontado;
    });

    /// <summary>
    /// Crédito de todos os cascos descontados se o <paramref name="casco"/> ficar com <paramref name="quantidade"/>: o
    /// serviço compara com o teto sem supervisor antes de descontar (a regra completa continua no
    /// <see cref="DescontarCascos"/>).
    /// </summary>
    public decimal DescontoCascosCom(ProdutoVenda casco, int quantidade, DateTimeOffset agora)
    {
        ArgumentNullException.ThrowIfNull(casco);
        var outros = _cascosDescontados.Where(c => c.ProdutoVasilhameId != casco.Id).Sum(c => c.Valor);
        return outros + Arredondamento.Arred2(Math.Max(0, quantidade) * PrecoCascoDescontado(casco, agora));
    }

    /// <summary>Preço do casco descontado: o da primeira vez nesta venda (snapshot, 11.3) ou o de varejo de agora.</summary>
    private decimal PrecoCascoDescontado(ProdutoVenda casco, DateTimeOffset agora) =>
        _cascosDescontados.FirstOrDefault(c => c.ProdutoVasilhameId == casco.Id) is { } anterior
            ? anterior.PrecoUnitario
            : MotorPreco.PrecoSemQuantidade(casco, casco.Precos?.PromocaoVigenteEm(agora) == true).Preco;

    /// <summary>
    /// Cheio retornável incluído ou aumentado depois do desconto pelos cascos (C11c): os vazios já descontados do mesmo
    /// casco estão no balcão e cobrem primeiro os novos devidos — passam a trazidos do item, e o desconto diminui. Sem
    /// isso, o "Cascos trazidos" (que só aceita todos os devidos com o casco descontado) contaria os mesmos vazios duas
    /// vezes. Se o cliente trouxe outros vazios, o operador desconta de novo no F11 › V.
    /// </summary>
    private void AbaterDescontadosPelosDevidos(ItemVenda cheio, decimal devidosAntes)
    {
        if (!ExigeCascos(cheio) || _produtos[cheio.ProdutoId].Produto.VasilhameProdutoId is not { } cascoId)
        {
            return;
        }

        var indice = _cascosDescontados.FindIndex(c => c.ProdutoVasilhameId == cascoId);
        var novos = CascosDevidos(cheio) - devidosAntes;
        if (indice < 0 || novos <= 0m)
        {
            return;
        }

        var descontado = _cascosDescontados[indice];
        var movidos = (int)Math.Min(descontado.Quantidade, novos);
        var resto = descontado.Quantidade - movidos;
        if (resto == 0)
        {
            _cascosDescontados.RemoveAt(indice);
        }
        else
        {
            _cascosDescontados[indice] = descontado with { Quantidade = resto };
        }

        _avisos.Add(
            $"{movidos} casco(s) {descontado.Descricao} já descontado(s) nesta venda passaram a trazidos do item {cheio.Sequencia}" +
            (resto == 0
                ? " (desconto dos cascos retirado)."
                : $" (ficam {resto} no desconto, R$ {NumeroBr.Dinheiro(_cascosDescontados[indice].Valor)}).") +
            " Se o cliente trouxe outros vazios, desconte-os de novo (F11 › Vasilhames).");
    }

    private IEnumerable<ItemVenda> CascosDe(ItemVenda cheio) =>
        _itens.Where(i => !i.Cancelado && i.VasilhameItemOrigemId == cheio.Id).OrderBy(i => i.Sequencia);

    private decimal CascosDevidos(ItemVenda cheio) =>
        _produtos.TryGetValue(cheio.ProdutoId, out var p) && p.Produto.VasilhameQuantidade is { } vq
            ? decimal.Ceiling(cheio.Quantidade * vq)
            : CascosDe(cheio).Sum(c => c.Quantidade);

    /// <summary>Ao diminuir o cheio, o casco cobrado nunca passa do devido (a tela pergunta os trazidos de novo).</summary>
    private void LimitarCascosAoDevido(ItemVenda cheio)
    {
        if (!ExigeCascos(cheio))
        {
            return;
        }

        // Há no máximo uma linha de casco por item cheio (RegistrarCascosTrazidos); devidos ≥ 1 com quantidade > 0.
        var devidos = CascosDevidos(cheio);
        var cobrados = 0m;
        if (CascosDe(cheio).FirstOrDefault() is { } casco)
        {
            if (casco.Quantidade > devidos)
            {
                casco.Quantidade = devidos;
                casco.ValorBruto = ValorBrutoValido(devidos, casco.PrecoUnitario);
            }

            cobrados = casco.Quantidade;
        }

        // O empréstimo (F3-B40) também cabe no devido, depois do cobrado; a tela pergunta os cascos de novo.
        if (EmprestadoDe(cheio) is { } emprestado && emprestado.Quantidade + cobrados > devidos)
        {
            var cabe = (int)Math.Max(0m, devidos - cobrados);
            _cascosEmprestados.Remove(emprestado);
            if (cabe > 0)
            {
                _cascosEmprestados.Add(emprestado with { Quantidade = cabe });
            }
        }
    }

    // ---------------------------------------------------------------- preço (PDV 11.3)

    /// <summary>Dica "Faltam N para o preço de atacado…" do item (informativa, PDV 11.3.1); nulo se não há.</summary>
    public DicaFaixa? DicaPreco(ItemVenda item)
    {
        ArgumentNullException.ThrowIfNull(item);
        if (item.Cancelado || !PrecoPelaRegra(item) || !_produtos.TryGetValue(item.ProdutoId, out var registrado))
        {
            return null;
        }

        var (porProduto, porGrupo) = QuantidadesDeReferencia();
        var grupo = registrado.Produto.Precos?.GrupoAtivo;
        return MotorPreco.ProximaFaixa(
            registrado.Produto,
            registrado.PromocaoVigente,
            porProduto.GetValueOrDefault(item.ProdutoId),
            grupo is null ? null : porGrupo.GetValueOrDefault(grupo.Id),
            Parametros);
    }

    /// <summary>Σ economia em relação ao varejo nas linhas de atacado/faixa/mix ("Economia atacado: R$ 3,60").</summary>
    public decimal EconomiaAtacado => ItensAtivos.Sum(i => i.EconomiaAtacado);

    private ParametrosPreco Parametros => TipoPreco == TipoPrecoVenda.Parcelado
        ? new(LojaId, _usaPrecoVolume, TipoPrecoAntesParcelado ?? TipoPrecoVenda.Varejo, Parcelado: true)
        : new(LojaId, _usaPrecoVolume, TipoPreco);

    /// <summary>
    /// Registra o snapshot na primeira inclusão do produto (PDV 11.3). Uma embalagem lida depois e que não estava no
    /// snapshot (código cadastrado no meio da venda) entra nele, para a recuperação reconhecer a linha do fardo.
    /// </summary>
    private ProdutoRegistrado Registrar(ProdutoVenda produto, DateTimeOffset agora, EmbalagemPreco? embalagem = null)
    {
        if (!_produtos.TryGetValue(produto.Id, out var registrado))
        {
            registrado = new ProdutoRegistrado(produto, produto.Precos?.PromocaoVigenteEm(agora) == true);
            _produtos[produto.Id] = registrado;
        }

        // Uma opção cadastrada no meio da venda entra no snapshot (sem mudar as que já estavam: o preço e a baixa delas
        // seguem os da primeira inclusão, como o preço do item), para a recuperação achar o vinculado e a ficha de toda
        // linha gravada.
        if (!ReferenceEquals(registrado.Produto.GruposComplementos, produto.GruposComplementos)
            && RegrasComplementos.Juntar(registrado.Produto.GruposComplementos, produto.GruposComplementos) is { } grupos
            && !ReferenceEquals(grupos, registrado.Produto.GruposComplementos))
        {
            registrado = registrado with { Produto = registrado.Produto with { GruposComplementos = grupos } };
            _produtos[produto.Id] = registrado;
        }

        var tabela = registrado.Produto.Precos ?? new TabelaPreco();
        if (embalagem is not null && tabela.Embalagens?.Any(e => e.CodigoBarrasId == embalagem.CodigoBarrasId) != true)
        {
            registrado = registrado with
            {
                Produto = registrado.Produto with { Precos = tabela with { Embalagens = [.. tabela.Embalagens ?? [], embalagem] } },
            };
            _produtos[produto.Id] = registrado;
        }

        return registrado;
    }

    /// <summary>
    /// Linhas que somam na quantidade de referência: não contam combo nem casco (11.3.1). A linha com o preço do orçamento
    /// conta (F3-B63; o <c>porProduto</c>/<c>porGrupo</c> do <c>rascunho-erp.ts</c>: o cliente leva a quantidade), mas o
    /// preço dela segue o orçamento (<see cref="PrecoPelaRegra"/>).
    /// </summary>
    private static bool ContaParaPreco(ItemVenda item) => !item.EhKit && !item.EhCasco;

    /// <summary>A linha cujo preço segue a regra 11.3: soma na referência e não tem o preço do orçamento.</summary>
    private static bool PrecoPelaRegra(ItemVenda item) => ContaParaPreco(item) && !item.PrecoDoOrcamento;

    private (Dictionary<Guid, decimal> PorProduto, Dictionary<Guid, decimal> PorGrupo) QuantidadesDeReferencia()
    {
        var porProduto = new Dictionary<Guid, decimal>();
        var porGrupo = new Dictionary<Guid, decimal>();
        foreach (var item in ItensAtivos.Where(ContaParaPreco))
        {
            porProduto[item.ProdutoId] = porProduto.GetValueOrDefault(item.ProdutoId) + item.Quantidade;
            if (_produtos.TryGetValue(item.ProdutoId, out var p) && p.Produto.Precos?.GrupoAtivo is { } grupo)
            {
                porGrupo[grupo.Id] = porGrupo.GetValueOrDefault(grupo.Id) + item.Quantidade;
            }
        }

        return (porProduto, porGrupo);
    }

    private PrecoResolvido Resolver(ProdutoRegistrado registrado, ItemVenda item, Dictionary<Guid, decimal> porProduto, Dictionary<Guid, decimal> porGrupo)
    {
        var grupo = registrado.Produto.Precos?.GrupoAtivo;
        return MotorPreco.Resolver(
            registrado.Produto,
            registrado.PromocaoVigente,
            porProduto.GetValueOrDefault(item.ProdutoId),
            grupo is null ? null : porGrupo.GetValueOrDefault(grupo.Id),
            item.Embalagem,
            Parametros);
    }

    /// <summary>
    /// Regra 11.3 em todas as linhas afetadas (11.3.1 "Recalcular"): a 12ª lata faz as 12 passarem ao atacado e
    /// cancelar uma volta todas ao varejo. Preço manual, balança tipo Valor, orçamento, combo e casco não mudam.
    /// </summary>
    private void Reprecificar()
    {
        if (_produtos.Count == 0)
        {
            return;
        }

        var (porProduto, porGrupo) = QuantidadesDeReferencia();
        foreach (var item in ItensAtivos.Where(i => PrecoPelaRegra(i) && !i.PrecoFixado && OrigemPreco.Recalculavel(i.OrigemPreco)).ToList())
        {
            if (!_produtos.TryGetValue(item.ProdutoId, out var registrado))
            {
                continue;
            }

            AplicarPreco(item, Resolver(registrado, item, porProduto, porGrupo));
        }

        // F3-B63: a linha com o preço do orçamento segue o orçamento até a quantidade dele e o cadastro no que passar.
        foreach (var item in ItensAtivos.Where(i => i.PrecoDoOrcamento && !i.EhKit && !i.PrecoFixado).ToList())
        {
            if (_produtos.TryGetValue(item.ProdutoId, out var registrado))
            {
                PrecificarLinhaDoOrcamento(item, registrado, porProduto, porGrupo);
            }
        }
    }

    private void AplicarPreco(ItemVenda item, PrecoResolvido r)
    {
        decimal preco;
        decimal bruto;
        // A camada de acréscimos do item (F3-B15; Padrões da Fase 3: regra 11.3 → adicionais dos complementos → gelada →
        // promoções): o adicional por unidade volta somado a todo preço recalculado.
        var acrescimo = item.AcrescimoUnitario;
        if (r.Origem == OrigemPreco.Embalagem && item.Embalagem is { Preco: { } precoEmbalagem } embalagem)
        {
            // Preço da embalagem é autoritativo (10.2): valor = arred2(preço × multiplicador); unitário com 4 casas.
            bruto = Arredondamento.Arred2((precoEmbalagem * (item.Quantidade / embalagem.Fator)) + (acrescimo * item.Quantidade));
            preco = Arredondamento.Arred4(bruto / item.Quantidade);
        }
        else
        {
            preco = r.Preco + acrescimo;
            bruto = ValorBrutoValido(item.Quantidade, preco);
        }

        if (bruto != item.ValorBruto)
        {
            AjustarDescontoAoNovoValor(item, bruto, Arredondamento.Arred2(item.Quantidade * preco));
        }

        item.PrecoTabela = preco;
        item.PrecoUnitario = preco;
        item.ValorBruto = bruto;
        item.OrigemPreco = r.Origem;
        item.QuantidadeReferenciaPreco = r.QuantidadeReferencia;
        item.GrupoPrecoQuantidadeId = r.GrupoId;
        item.PrecoVarejo = r.PrecoVarejo;
        item.LimiarPreco = r.Limiar;
        item.NomeGrupoPreco = r.GrupoNome;
    }

    /// <summary>
    /// Preço mudou (11.3.1, "Desconto no item"): desconto em % é reaplicado; em R$ é mantido e limitado ao novo
    /// <c>valor_bruto − 0,01</c>, com aviso. O R$ também não pode passar do teto aceito (limite do operador ou % liberado,
    /// decisão 27): a 12ª lata que derruba o preço ao atacado não faz um desconto de 9,98% virar 10,91% sem supervisor.
    /// </summary>
    private void AjustarDescontoAoNovoValor(ItemVenda item, decimal novoBruto, decimal novoValorTabela)
    {
        if (item.DescontoItem <= 0m)
        {
            return;
        }

        var maximo = novoBruto - item.DescontoPromocao - Arredondamento.Centavo;
        var novo = item.DescontoItemPct is { } pct ? Arredondamento.ValorDoPercentual(novoBruto, pct) : item.DescontoItem;
        if (item.DescontoItemPct is null && item.TetoDescontoPct is { } teto)
        {
            var pelaRegra = Arredondamento.Truncar2(novoValorTabela * teto / 100m);
            if (novo > pelaRegra)
            {
                maximo = Math.Min(maximo, pelaRegra);
            }
        }

        if (novo > maximo)
        {
            novo = Math.Max(0m, maximo);
            _avisos.Add(novo > 0m
                ? $"Desconto do item {item.Sequencia} ajustado para R$ {NumeroBr.Dinheiro(novo)}: o preço do item mudou."
                : $"Desconto do item {item.Sequencia} removido: o preço do item mudou.");
        }

        item.DescontoItem = novo;
        if (novo == 0m)
        {
            item.DescontoItemPct = null;
            item.TetoDescontoPct = null;
        }
    }

    /// <summary>
    /// A inclusão aceita o preço digitado (10.1, 10.4): o genérico e o "Solicita preço PDV"; e o produto avulso de preço
    /// zero, como o "Solicita preço PDV", quando o operador tem <c>pdv.venda.alterar_preco</c>.
    /// </summary>
    public static bool PedePreco(ProdutoVenda produto, bool liberaSemPreco)
    {
        ArgumentNullException.ThrowIfNull(produto);
        return produto.PedePreco || (liberaSemPreco && !produto.EhKit && produto.PrecoBase <= 0m);
    }

    /// <summary>Item avulso, kit e casco: ativo, vendável e com preço &gt; 0 (PDV 10.1).</summary>
    private static void ValidarVendavel(ProdutoVenda produto)
    {
        ValidarComponente(produto);
        if (produto.PrecoBase <= 0m)
        {
            throw new RegraNegocioException($"Produto sem preço — procure o supervisor ({produto.Descricao}).");
        }
    }

    /// <summary>
    /// Componente ou alternativa de combo (10.9.1): ativo, vendável e preço ≥ 0 com até 4 casas. Preço 0 é permitido
    /// ("GELO BRINDE"): o componente só não pesa no rateio (todos 0 = rateio pela quantidade) e o mínimo de R$ 0,01 por
    /// linha do <see cref="RateioCombo"/> continua valendo.
    /// </summary>
    private static void ValidarComponente(ProdutoVenda produto)
    {
        if (!produto.Ativo)
        {
            throw new RegraNegocioException($"Produto inativo — não pode ser vendido ({produto.Descricao}).");
        }

        if (!produto.Vendavel)
        {
            throw new RegraNegocioException($"Produto não é vendável no PDV ({produto.Descricao}).");
        }

        if (produto.PrecoBase < 0m)
        {
            throw new RegraNegocioException($"Produto com preço negativo — procure o gerente ({produto.Descricao}).");
        }

        if (!Arredondamento.CabeEm(produto.PrecoBase, Arredondamento.CasasPreco))
        {
            throw new RegraNegocioException("Preço do produto com mais de 4 casas decimais — procure o gerente.");
        }
    }

    /// <summary>
    /// Componentes que a Fase 1 não vende dentro de combo (decisão 23): o retornável (a linha do kit não pergunta nem
    /// cobra cascos) e o produzido (sem estoque próprio; o <c>componentes_estoque</c> da ficha técnica ainda não é
    /// preenchido). O ERP recusa no cadastro; aqui é a defesa para cadastros antigos/importados. Nulo = permitido.
    /// </summary>
    public static string? MotivoComponenteProibido(ProdutoVenda produto)
    {
        ArgumentNullException.ThrowIfNull(produto);
        if (produto.VasilhameProdutoId is not null)
        {
            return "produto retornável não pode ser componente de combo";
        }

        return produto.Tipo == TipoProduto.Produzido ? "produto produzido (ficha técnica) não pode ser componente de combo" : null;
    }

    /// <summary>
    /// A quantidade nova passa pelas regras de formato do <see cref="AlterarQuantidade"/>: maior que zero e até
    /// 9.999,999, no máximo 3 casas, inteira fora do fracionável e múltipla do fator da embalagem (só a de fator maior que
    /// 1). A linha da etiqueta de balança não muda (10.10, regra 7; F3-B21). É a mesma regra que a alteração aplica: quem
    /// decide se a redução pede o controle de cancelar item (o <c>ServicoVenda</c>) usa esta, e nenhuma redução aceita pelo
    /// Core fica fora dele (README do PDV › decisão 88).
    /// </summary>
    public static bool QuantidadeAceita(ItemVenda item, decimal quantidade)
    {
        ArgumentNullException.ThrowIfNull(item);
        return !item.EhEtiqueta && MotivoQuantidadeInvalida(quantidade, item.Fracionavel) is null && MultiploDoFator(item, quantidade);
    }

    private static bool MultiploDoFator(ItemVenda item, decimal quantidade) =>
        item.Embalagem is not { Fator: > 1m } e || quantidade % e.Fator == 0m;

    private static void ExigirMultiploDoFator(ItemVenda item, decimal quantidade, string oQue)
    {
        if (!MultiploDoFator(item, quantidade) && item.Embalagem is { } e)
        {
            throw new RegraNegocioException(
                $"{oQue} do item {item.Sequencia} deve ser em múltiplos de {e.Fator:0.###} (embalagem {e.Sigla ?? "EMB"} com {e.Fator:0.###}).");
        }
    }

    private void ExigirEspacoItens(int novos)
    {
        if (_itens.Count + novos > MaximoItens)
        {
            throw new RegraNegocioException($"Limite de {MaximoItens} itens por venda atingido. Finalize esta venda e abra outra.");
        }
    }

    private int ProximaSequencia() => _itens.Count == 0 ? 1 : _itens.Max(i => i.Sequencia) + 1;

    /// <summary>
    /// Com pagamento lançado, o total não pode cair (README, decisão 8): o recálculo do atacado (a 12ª lata) também
    /// reduz o total, então a operação é desfeita e o operador remove o pagamento antes.
    /// </summary>
    private void ExigirTotalNaoReduzidoComPagamento(decimal totalAntes, string acao)
    {
        if (Total < totalAntes)
        {
            ExigirSemPagamentos(acao);
        }
    }

    // ---------------------------------------------------------------- descontos

    /// <summary>Desconto no item (PDV 12.2): substitui o desconto anterior do item. Valida o limite do operador (12.3).</summary>
    public ResultadoDesconto AplicarDescontoItem(int sequencia, Desconto desconto, decimal limiteOperadorPct, Liberacao? liberacao = null)
    {
        ArgumentNullException.ThrowIfNull(desconto);
        ExigirStatus(StatusVenda.EmAndamento, "dar desconto");
        var item = ObterItemAtivo(sequencia);
        ExigirSemPagamentos("dar desconto");
        if (item.Kit is { } kit)
        {
            return AplicarDescontoCombo(item, kit, desconto, limiteOperadorPct, liberacao);
        }

        // F3-B63 (D258): o desconto do operador entra por cima da parte do orçamento, que fica de fora do limite.
        var maximo = item.ValorBruto - item.DescontoPromocao - item.DescontoItemOrcamento;
        var valor = desconto.ValorSobre(item.ValorBruto);
        if (valor <= 0m || valor >= maximo)
        {
            throw new RegraNegocioException(
                $"O desconto do item deve ser maior que zero e menor que R$ {NumeroBr.Dinheiro(maximo)}.");
        }

        // Só o % digitado tem a folga do arredondamento: 10% de 0,99 vira 0,10 (10,10%) e continua dentro de 10%.
        var arredondaAgora = desconto.Tipo == TipoDesconto.Percentual ? 1 : 0;
        var ativos = ItensAtivos.ToList();
        var medidaItem = new MedidaDesconto(valor + item.ReducaoPrecoManual, item.ValorTabela, arredondaAgora);
        var medidaVenda = new MedidaDesconto(
            ativos.Sum(i => i.Sequencia == sequencia ? valor : i.DescontoNoLimite) + ativos.Sum(i => i.ReducaoPrecoManual) + DescontoTotalDoOperador,
            ativos.Sum(i => i.ValorTabela),
            ativos.Count(i => i.Sequencia != sequencia && i.DescontoNoLimite > 0m) + (DescontoTotalDoOperador > 0m ? 1 : 0) + arredondaAgora);

        var resultado = AvaliarLimite([medidaItem, medidaVenda], valor, limiteOperadorPct, liberacao);
        if (!resultado.Aplicado)
        {
            return resultado;
        }

        Atomico(() =>
        {
            item.DescontoItem = valor + item.DescontoItemOrcamento;
            // O % só descreve o desconto inteiro do item: com a parte do orçamento (em R$), não é reaplicado.
            item.DescontoItemPct = desconto.Tipo == TipoDesconto.Percentual && item.DescontoItemOrcamento == 0m ? desconto.Valor : null;
            item.TetoDescontoPct = Math.Max(limiteOperadorPct, medidaItem.Percentual);
            AceitarNoTetoDoTotal(medidaVenda, limiteOperadorPct, resultado.PorLiberacao);
            if (resultado.PorLiberacao)
            {
                item.AutorizadoPorId = liberacao!.SupervisorId;
            }

            Recalcular();
            // Por último: nada que ainda possa falhar vem depois (o Reverter também a desfaz).
            if (resultado.PorLiberacao)
            {
                RegistrarLiberacao(liberacao!, AcaoLiberacao.DescontoItem, item.Id, resultado.PercentualPedido);
            }
        });
        return resultado;
    }

    /// <summary>Um desconto de item aceito (no limite ou liberado) também passa a valer no teto do desconto no total.</summary>
    private void AceitarNoTetoDoTotal(MedidaDesconto medidaVenda, decimal limiteOperadorPct, bool porLiberacao)
    {
        if (_tetoDescontoTotalPct is { } teto)
        {
            _tetoDescontoTotalPct = Math.Max(teto, DescontoTotalPct is null ? medidaVenda.Percentual
                : porLiberacao ? medidaVenda.PercentualComFolga
                : limiteOperadorPct);
        }
    }

    /// <summary>
    /// Teto do desconto no total em %: o limite do operador quando a medida cabe nele, senão o % liberado. A folga do
    /// arredondamento não vira teto de quem está no limite (13% de R$ 0,15 cabe em 10%, mas não em uma venda grande).
    /// </summary>
    private static decimal TetoDoPercentual(MedidaDesconto medida, decimal limiteOperadorPct) =>
        medida.CabeEm(limiteOperadorPct) ? limiteOperadorPct : Math.Max(limiteOperadorPct, medida.PercentualComFolga);

    public void RemoverDescontoItem(int sequencia) => Atomico(() =>
    {
        ExigirStatus(StatusVenda.EmAndamento, "remover desconto");
        var item = ObterItemAtivo(sequencia);
        var linhas = item.Kit is { } kit ? LinhasDoCombo(kit.GrupoId) : [item];
        if (linhas.All(l => l.DescontoNoLimite == 0m))
        {
            throw new RegraNegocioException(linhas.Any(l => l.DescontoItemOrcamento > 0m)
                ? $"O item {sequencia} só tem o desconto do orçamento, que fica com ele."
                : $"O item {sequencia} não tem desconto.");
        }

        foreach (var linha in linhas)
        {
            // F3-B63: a parte do orçamento fica (sai com o item ou com o orçamento).
            linha.DescontoItem = linha.DescontoItemOrcamento;
            linha.DescontoItemPct = null;
            linha.TetoDescontoPct = null;
        }

        Recalcular();
    });

    // ---------------------------------------------------------------- alteração de preço (PDV 10.5)

    /// <summary>
    /// <c>Ctrl+F6</c> com o item selecionado (PDV 10.5; Fase 3, F3-B16): o preço unitário passa a ser o digitado, com
    /// <c>origem_preco = 'manual'</c> (nunca mais recalculado) e o <c>preco_tabela</c> mantido (no atacado, na faixa, no mix e
    /// na embalagem, o varejo: <see cref="ItemVenda.PrecoTabelaParaPrecoManual"/>). A redução em relação à
    /// tabela (<c>reducao_preco_manual</c>, 12.3) conta no limite de desconto do item e da venda; acima do limite do
    /// operador, o supervisor libera (a linha de <c>liberacoes</c> com a ação <c>alterar_preco</c>). Subir o preço não
    /// passa pelo limite.
    /// </summary>
    /// <param name="exigeLiberacao">
    /// O operador sem <c>pdv.venda.alterar_preco</c>: a alteração inteira (até a que sobe o preço) é do supervisor, como o
    /// desconto sem a permissão (12.2); a tela passa o limite do operador como 0%.
    /// </param>
    public ResultadoDesconto AlterarPrecoItem(
        int sequencia, decimal preco, decimal limiteOperadorPct, Liberacao? liberacao = null, bool exigeLiberacao = false)
    {
        ExigirStatus(StatusVenda.EmAndamento, "alterar o preço");
        var item = ObterItemAtivo(sequencia);
        ExigirSemPagamentos("alterar o preço");
        if (item.EhKit)
        {
            throw new RegraNegocioException("Item de combo: o preço é o do combo (cancele e inclua de novo).");
        }

        if (item.OrigemPreco == OrigemPreco.Balanca)
        {
            // A etiqueta tipo Valor: o cliente paga o valor impresso e a quantidade saiu dele (10.10, regra 1; F3-B21).
            throw new RegraNegocioException($"O item {sequencia} é de etiqueta de balança por valor: o valor é o impresso (cancele e bipe de novo).");
        }

        if (item.PrecoDoOrcamento)
        {
            // F3-B63: o preço é o do orçamento importado; o desconto do operador entra por cima (F6).
            throw new RegraNegocioException($"O item {sequencia} veio do orçamento com o preço dele: dê desconto (F6) em vez de alterar o preço.");
        }

        // O preço digitado tira a promoção da linha (ela não vale no preço manual), então só o desconto do operador impede.
        if (item.DescontoItem > 0m || (item.DescontoPromocao > 0m && !ReavaliaPromocoes))
        {
            throw new RegraNegocioException($"O item {sequencia} tem desconto: remova o desconto antes de alterar o preço.");
        }

        _ = RegrasPrecoManual.ValidarPreco(preco);
        if (preco == item.PrecoUnitario)
        {
            throw new RegraNegocioException($"O preço do item {sequencia} já é R$ {NumeroBr.Preco(preco)}.");
        }

        var bruto = ValorBrutoValido(item.Quantidade, preco);
        // O atacado, a faixa, o mix e a embalagem dependem da quantidade: a linha manual leva o varejo como tabela, e a
        // redução é medida contra ele (senão diminuir a quantidade depois tiraria o desconto real do limite; 12.3).
        var precoTabela = item.PrecoTabelaParaPrecoManual;
        var valorTabela = Arredondamento.Arred2(item.Quantidade * precoTabela);
        var reducao = Math.Max(0m, valorTabela - bruto);

        // O % é sobre o valor de tabela (12.3): a redução vem de dois arred2 (o bruto e o de tabela), meio centavo de folga.
        var ativos = ItensAtivos.ToList();
        var medidaItem = new MedidaDesconto(reducao, valorTabela, reducao > 0m ? 1 : 0);
        var medidaVenda = new MedidaDesconto(
            ativos.Sum(i => i.DescontoNoLimite) + ativos.Sum(i => i.Sequencia == sequencia ? reducao : i.ReducaoPrecoManual) + DescontoTotalDoOperador,
            ativos.Sum(i => i.Sequencia == sequencia ? valorTabela : i.ValorTabela),
            ativos.Count(i => i.DescontoNoLimite > 0m) + (DescontoTotalDoOperador > 0m ? 1 : 0) + medidaItem.Arredondamentos);
        // A alteração que não aumenta a redução do item (subir o preço, ou reduzir menos) só diminui o desconto da venda:
        // passa sem o limite, mesmo que outra redução já aceita (liberada) esteja acima do limite deste operador.
        var resultado = exigeLiberacao
            ? AvaliarLiberacaoObrigatoria([medidaItem, medidaVenda], bruto, liberacao)
            : reducao <= item.ReducaoPrecoManual
                ? new ResultadoDesconto(SituacaoDesconto.Aplicado, medidaItem.Percentual, bruto)
                : AvaliarLimite([medidaItem, medidaVenda], bruto, limiteOperadorPct, liberacao);
        if (!resultado.Aplicado)
        {
            return resultado;
        }

        Atomico(() =>
        {
            item.PrecoTabela = precoTabela;
            item.PrecoUnitario = preco;
            item.ValorBruto = bruto;
            item.OrigemPreco = OrigemPreco.Manual;
            item.GrupoPrecoQuantidadeId = null;
            item.QuantidadeReferenciaPreco = null;
            item.LimiarPreco = null;
            item.NomeGrupoPreco = null;
            AceitarNoTetoDoTotal(medidaVenda, limiteOperadorPct, resultado.PorLiberacao);
            if (resultado.PorLiberacao)
            {
                item.AutorizadoPorId = liberacao!.SupervisorId;
            }

            Recalcular();
            if (resultado.PorLiberacao)
            {
                RegistrarLiberacao(liberacao!, AcaoLiberacao.AlterarPreco, item.Id, resultado.PercentualPedido);
            }
        });
        return resultado;
    }

    /// <summary>
    /// <c>F8</c> Tipo de preço (PDV 11.2; Fase 3, F3-B17; F3-Q2): troca o <c>vendas.tipo_preco</c> da venda em andamento
    /// entre Varejo e Atacado e recalcula pela regra 11.3 todas as linhas recalculáveis (<see cref="OrigemPreco.Recalculavel"/>,
    /// inclusive a do fardo: no Atacado o candidato atacado entra sem a quantidade mínima e vale o menor, 11.3.1), com os
    /// adicionais dos complementos preservados. O preço manual, o combo, o casco e as linhas sem snapshot ficam como estão;
    /// o produto sem preço de atacado fica no varejo (ou na faixa/mix que já valia). A diferença não é desconto (12.3). O
    /// desconto do item em % é refeito e o em R$ fica dentro do teto (11.3.1), e o desconto no total em R$ também
    /// (decisão 27). Só sem pagamento lançado (o total muda; o parcelado volta com o F3-B18).
    /// </summary>
    /// <param name="temPermissaoAtacado">
    /// O operador tem <c>pdv.venda.tipo_preco_atacado</c>: sem ela, o Atacado pede o supervisor (<paramref name="liberacao"/>,
    /// que vira a linha <c>tipo_preco</c> de <c>liberacoes</c>, da venda toda). A volta ao Varejo não pede permissão.
    /// </param>
    public ResultadoTipoPreco AlterarTipoPreco(string tipo, bool temPermissaoAtacado, Liberacao? liberacao = null)
    {
        ArgumentNullException.ThrowIfNull(tipo);
        ExigirStatus(StatusVenda.EmAndamento, "trocar o tipo de preço");
        if (tipo == TipoPrecoVenda.Parcelado)
        {
            throw new RegraNegocioException("O preço parcelado não se escolhe no F8: ele vem do pagamento em mais de uma parcela.");
        }

        if (!TipoPrecoVenda.DoF8.Contains(tipo))
        {
            throw new RegraNegocioException($"Tipo de preço inválido: {tipo}.");
        }

        if (tipo == TipoPreco)
        {
            throw new RegraNegocioException($"A venda já está no preço {TipoPrecoVenda.Rotulo(tipo).ToUpperInvariant()}.");
        }

        ExigirSemPagamentos("trocar o tipo de preço");
        var totalAntes = Total;
        var porLiberacao = tipo == TipoPrecoVenda.Atacado && !temPermissaoAtacado;
        if (porLiberacao)
        {
            if (liberacao is null)
            {
                return new ResultadoTipoPreco(SituacaoDesconto.ExigeLiberacao, tipo, totalAntes, totalAntes, 0);
            }

            if (string.IsNullOrWhiteSpace(liberacao.Motivo) || liberacao.Motivo.Trim().Length > MotivoLiberacaoMaximo)
            {
                throw new RegraNegocioException($"Informe o motivo da liberação (até {MotivoLiberacaoMaximo} caracteres).");
            }
        }

        var precosAntes = ItensAtivos.ToDictionary(i => i.Sequencia, i => i.PrecoUnitario);
        Atomico(() =>
        {
            TipoPreco = tipo;
            Recalcular(ajustarDescontoTotalAoTeto: true);
            if (porLiberacao)
            {
                RegistrarLiberacao(liberacao!, AcaoLiberacao.TipoPreco, null, null);
            }
        });
        var alteradas = ItensAtivos.Count(i => precosAntes.TryGetValue(i.Sequencia, out var antes) && antes != i.PrecoUnitario);
        return new ResultadoTipoPreco(SituacaoDesconto.Aplicado, tipo, totalAntes, Total, alteradas, porLiberacao);
    }

    // ---------------------------------------------------------------- gelada e parcelado (PDV 11.2, 11.4; F3-B18)

    /// <summary>
    /// <c>Alt+G</c> Gelada (PDV 11.4; Fase 3, F3-B18): liga ou desliga o gelado no item. Ligado, soma por unidade o
    /// <c>produtos_lojas.acrescimo_gelada</c> do snapshot da primeira inclusão ao <c>preco_unitario</c> e ao
    /// <c>preco_tabela</c> (a camada de acréscimos do item, depois dos complementos; <c>origem_preco</c> mantém a origem): não é
    /// acréscimo da venda (não vai ao <c>acrescimo_total</c> nem a <c>vOutro</c>) nem desconto. Só no item que a regra 11.3
    /// recalcula (fora do combo, do casco, da balança tipo Valor, do orçamento, do preço digitado e da linha sem snapshot) e
    /// só com o acréscimo &gt; 0 na loja; desligar usa o valor que foi somado. O desconto do item em % é refeito e o em R$
    /// fica no teto (11.3.1). Com pagamento lançado, ligar pode (o total sobe, como incluir um item) e desligar só se o
    /// total não cair (decisão 8).
    /// </summary>
    public ResultadoGelado AlternarGelado(int sequencia)
    {
        ExigirStatus(StatusVenda.EmAndamento, "marcar o gelado");
        var item = ObterItemAtivo(sequencia);
        if (item.EhKit)
        {
            throw new RegraNegocioException("Item de combo: o gelado não se aplica ao combo.");
        }

        if (item.EhCasco)
        {
            throw new RegraNegocioException("Item de casco: o gelado é do produto cheio.");
        }

        if (item.OrigemPreco is OrigemPreco.Manual or OrigemPreco.Balanca or OrigemPreco.Orcamento or OrigemPreco.KitRateio)
        {
            throw new RegraNegocioException(item.OrigemPreco == OrigemPreco.Manual
                ? $"O item {sequencia} tem o preço digitado: o preço é o digitado (cancele e inclua de novo para o gelado)."
                : $"O item {sequencia} tem o preço fechado: o gelado não se aplica.");
        }

        if (item.PrecoFixado || !_produtos.TryGetValue(item.ProdutoId, out var registrado))
        {
            throw new RegraNegocioException($"O item {sequencia} foi recuperado sem o cadastro da inclusão: cancele e inclua de novo para o gelado.");
        }

        var acrescimo = item.Gelado ? 0m : registrado.Produto.Precos?.AcrescimoGelada ?? 0m;
        if (!item.Gelado && acrescimo <= 0m)
        {
            throw new RegraNegocioException($"{item.Descricao} não tem preço gelado nesta loja.");
        }

        if (!item.Gelado && !Arredondamento.CabeEm(acrescimo, Arredondamento.CasasPreco))
        {
            throw new RegraNegocioException("Acréscimo gelada inválido no cadastro — procure o gerente.");
        }

        var totalAntes = Total;
        var antes = item.AcrescimoGelada;
        Atomico(() =>
        {
            item.AcrescimoGelada = acrescimo;
            _ = ValorBrutoValido(item.Quantidade, item.PrecoUnitario - antes + acrescimo);
            Recalcular(ajustarDescontoTotalAoTeto: true);
            ExigirTotalNaoReduzidoComPagamento(totalAntes, "tirar o gelado");
        });
        return new ResultadoGelado(sequencia, item.Gelado, item.Gelado ? acrescimo : antes, totalAntes, Total);
    }

    /// <summary>
    /// Quanto o preço parcelado mudaria a venda (PDV 11.2; F3-B18), sem mudar nada: a prévia da confirmação "Preço parcelado:
    /// total passa de R$ X para R$ Y". <see cref="ResultadoParcelado.Aplica"/> falso = nenhum item tem <c>preco_parcelado</c>
    /// (ou a venda já está no parcelado): o pagamento em parcelas segue sem mudar o preço (D74).
    /// </summary>
    public ResultadoParcelado PreverPrecoParcelado()
    {
        var totalAntes = Total;
        if (TipoPreco == TipoPrecoVenda.Parcelado)
        {
            return new ResultadoParcelado(totalAntes, totalAntes, 0);
        }

        var foto = Fotografar();
        try
        {
            return PassarAoParcelado(totalAntes);
        }
        finally
        {
            Reverter(foto);
        }
    }

    /// <summary>
    /// O preço parcelado confirmado (PDV 11.2, 11.3 passo 9; F3-B18; D74): na tela de pagamento, antes de passar o cartão
    /// em mais de uma parcela numa forma que parcela, a venda passa a <c>tipo_preco = 'parcelado'</c> e as linhas que a regra
    /// recalcula com <c>preco_parcelado &gt; 0</c> passam a ele (<c>origem_preco = 'parcelado'</c>, com os adicionais e o
    /// gelado); as demais ficam no tipo do <c>F8</c> (<see cref="TipoPrecoAntesParcelado"/>). Nenhum item com o preço
    /// parcelado: não muda nada (<see cref="ResultadoParcelado.Aplica"/> falso). Recusado com pagamento eletrônico (cartão
    /// ou PIX) já aprovado: aquele valor foi cobrado com o preço de antes. Recusado também quando o parcelado menor que o preço
    /// atual (D125, decisão 3) não deixa valor para o pagamento parcelado (<see cref="MotivoParceladoSemValor"/>). A volta é
    /// <see cref="VoltarDoPrecoParcelado"/>.
    /// </summary>
    /// <param name="valorInformado">
    /// O valor que o operador informou para o cartão em parcelas, antes do parcelado (a maquininha cobra ele mais a
    /// <see cref="ResultadoParcelado.Diferenca"/>); nulo confere só o total contra o já pago.
    /// </param>
    public ResultadoParcelado AplicarPrecoParcelado(decimal? valorInformado = null)
    {
        ExigirStatus(StatusVenda.EmPagamento, "aplicar o preço parcelado");
        if (TipoPreco == TipoPrecoVenda.Parcelado)
        {
            return new ResultadoParcelado(Total, Total, 0);
        }

        if (MotivoParceladoRecusado is { } motivo)
        {
            throw new RegraNegocioException(motivo);
        }

        var totalAntes = Total;
        var foto = Fotografar();
        try
        {
            var resultado = PassarAoParcelado(totalAntes);
            if (!resultado.Aplica)
            {
                Reverter(foto);
            }
            else if (MotivoParceladoSemValor(resultado, valorInformado) is { } semValor)
            {
                throw new RegraNegocioException(semValor);
            }

            return resultado;
        }
        catch
        {
            Reverter(foto);
            throw;
        }
    }

    /// <summary>
    /// Por que o preço parcelado não entra agora (PDV 11.2: "com pagamento eletrônico já aprovado, a troca para parcelado é
    /// recusada"); nulo = pode. A tela confere antes de pedir a confirmação.
    /// </summary>
    public string? MotivoParceladoRecusado => PagamentosAtivos.FirstOrDefault(p => p.Eletronico) is { } eletronico
        ? $"Já há pagamento eletrônico aprovado ({eletronico.DescricaoForma}): o preço parcelado não se aplica. Lance em 1 parcela, "
          + "ou remova o pagamento eletrônico antes."
        : null;

    /// <summary>
    /// O parcelado menor que o preço atual (D125, decisão 3) com dinheiro já lançado (decisão 4) pode derrubar o total até o
    /// já pago, ou deixar o cartão em parcelas com valor zero ou negativo: recusado (com pagamento lançado o total não cai
    /// abaixo do pago, README do PDV, decisão 8). Nulo = pode. A tela confere na prévia, antes de pedir a confirmação.
    /// </summary>
    public string? MotivoParceladoSemValor(ResultadoParcelado previa, decimal? valorInformado = null)
    {
        ArgumentNullException.ThrowIfNull(previa);
        if (!previa.Aplica || (previa.TotalDepois > Pago && (valorInformado is not { } valor || valor + previa.Diferenca > 0m)))
        {
            return null;
        }

        return $"O preço parcelado leva o total a R$ {NumeroBr.Dinheiro(previa.TotalDepois)} e não sobra valor para o cartão em "
               + $"parcelas (já pago R$ {NumeroBr.Dinheiro(Pago)}): lance em 1 parcela, ou remova o pagamento lançado antes.";
    }

    /// <summary>
    /// A venda está no preço parcelado sem nenhum pagamento ativo em mais de uma parcela (a maquininha recusou, a liberação
    /// da forma foi negada, a queda entre o "Confirmar" e a maquininha): o estado que <see cref="VoltarDoPrecoParcelado"/>
    /// desfaz antes de a tela mostrar valores à vista (F3-B18).
    /// </summary>
    public bool ParceladoSemPagamentoParcelado =>
        Aberta && TipoPreco == TipoPrecoVenda.Parcelado && !PagamentosAtivos.Any(p => p.Parcelas > 1);

    private ResultadoParcelado PassarAoParcelado(decimal totalAntes)
    {
        var antes = ItensAtivos.ToDictionary(i => i.Sequencia, i => (i.OrigemPreco, i.PrecoUnitario));
        TipoPrecoAntesParcelado = TipoPreco;
        TipoPreco = TipoPrecoVenda.Parcelado;
        Recalcular(ajustarDescontoTotalAoTeto: true);
        var alteradas = ItensAtivos.Count(i => i.OrigemPreco == OrigemPreco.Parcelado
                                              && antes.TryGetValue(i.Sequencia, out var a) && a.OrigemPreco != OrigemPreco.Parcelado);
        return new ResultadoParcelado(totalAntes, Total, alteradas);
    }

    /// <summary>
    /// Sai do preço parcelado quando a venda não tem mais pagamento ativo em mais de uma parcela (o pagamento removido, a
    /// maquininha recusada antes do lançamento, a volta a 1 parcela; PDV 11.2; F3-B18): o tipo volta ao do <c>F8</c> e as
    /// linhas, aos preços dele. Devolve se voltou. Com outro pagamento parcelado ativo, fica como está. A venda recuperada
    /// depois de uma queda passa por aqui na abertura (<c>ServicoVenda.RecuperarAsync</c>), não no <see cref="RegistrarProdutos"/>
    /// (que também refaz a venda depois de um erro, com o parcelado confirmado ainda na tela da maquininha).
    /// </summary>
    public bool VoltarDoPrecoParcelado()
    {
        if (!ParceladoSemPagamentoParcelado)
        {
            return false;
        }

        Atomico(() =>
        {
            TipoPreco = TipoPrecoAntesParcelado ?? TipoPrecoVenda.Varejo;
            TipoPrecoAntesParcelado = null;
            Recalcular(ajustarDescontoTotalAoTeto: true);
        });
        return true;
    }

    /// <summary>
    /// A ação toda pede o supervisor (o operador sem a permissão dela): sem a liberação, <c>ExigeLiberacao</c>; com ela, o
    /// % pedido precisa caber no limite do supervisor, e a liberação é sempre usada (vai em <c>liberacoes</c>).
    /// </summary>
    private static ResultadoDesconto AvaliarLiberacaoObrigatoria(IReadOnlyList<MedidaDesconto> medidas, decimal valor, Liberacao? liberacao)
    {
        var pedido = medidas.Max(m => m.Percentual);
        if (liberacao is null)
        {
            return new ResultadoDesconto(SituacaoDesconto.ExigeLiberacao, pedido, valor);
        }

        if (string.IsNullOrWhiteSpace(liberacao.Motivo) || liberacao.Motivo.Trim().Length > MotivoLiberacaoMaximo)
        {
            throw new RegraNegocioException($"Informe o motivo da liberação (até {MotivoLiberacaoMaximo} caracteres).");
        }

        return medidas.All(m => m.CabeEm(liberacao.LimiteEfetivoPct))
            ? new ResultadoDesconto(SituacaoDesconto.Aplicado, pedido, valor, PorLiberacao: true)
            : new ResultadoDesconto(SituacaoDesconto.LiberacaoInsuficiente, pedido, valor);
    }

    /// <summary>
    /// Desconto de item numa linha de combo (10.9.1): vale para o combo inteiro (o valor do combo) e é rateado entre
    /// as linhas pelo <c>valor_bruto</c>, com o algoritmo da 12.4 (nenhuma linha com líquido zero).
    /// </summary>
    private ResultadoDesconto AplicarDescontoCombo(ItemVenda escolhido, DadosKit kit, Desconto desconto, decimal limiteOperadorPct, Liberacao? liberacao)
    {
        var linhas = LinhasDoCombo(kit.GrupoId);
        var bases = linhas.Select(l => new BaseRateio(l.Sequencia, l.ValorBruto - l.DescontoPromocao)).ToList();
        var valorCombo = linhas.Sum(l => l.ValorBruto);
        var valor = desconto.ValorSobre(valorCombo);
        var maximo = Rateio.DescontoMaximo(bases);
        if (valor <= 0m || valor > maximo)
        {
            throw new RegraNegocioException(
                $"O desconto do combo deve ser maior que zero e no máximo R$ {NumeroBr.Dinheiro(Math.Max(0m, maximo))}.");
        }

        var doGrupo = linhas.Select(l => l.Sequencia).ToHashSet();
        var arredondaAgora = desconto.Tipo == TipoDesconto.Percentual ? 1 : 0;
        var ativos = ItensAtivos.ToList();
        var medidaItem = new MedidaDesconto(valor, valorCombo, arredondaAgora);
        var medidaVenda = new MedidaDesconto(
            ativos.Where(i => !doGrupo.Contains(i.Sequencia)).Sum(i => i.DescontoNoLimite) + valor + ativos.Sum(i => i.ReducaoPrecoManual) + DescontoTotalDoOperador,
            ativos.Sum(i => i.ValorTabela),
            ativos.Count(i => !doGrupo.Contains(i.Sequencia) && i.DescontoNoLimite > 0m) + (DescontoTotalDoOperador > 0m ? 1 : 0) + arredondaAgora);
        var resultado = AvaliarLimite([medidaItem, medidaVenda], valor, limiteOperadorPct, liberacao);
        if (!resultado.Aplicado)
        {
            return resultado;
        }

        Atomico(() =>
        {
            var partes = Rateio.Distribuir(bases, valor, TipoRateio.Desconto);
            AceitarNoTetoDoTotal(medidaVenda, limiteOperadorPct, resultado.PorLiberacao);
            foreach (var linha in linhas)
            {
                linha.DescontoItem = partes[linha.Sequencia];
                linha.DescontoItemPct = null;
                if (resultado.PorLiberacao)
                {
                    linha.AutorizadoPorId = liberacao!.SupervisorId;
                }
            }

            Recalcular();
            if (resultado.PorLiberacao)
            {
                RegistrarLiberacao(liberacao!, AcaoLiberacao.DescontoItem, escolhido.Id, resultado.PercentualPedido);
            }
        });
        return resultado;
    }

    /// <summary>
    /// Desconto no total (PDV 12.2): substitui o anterior; em % é recalculado quando os itens mudam, em R$ fica fixo.
    /// Limite: Σ(valor_bruto − desconto_item − desconto_promocao) menos R$ 0,01 por item (nenhum item com líquido zero).
    /// </summary>
    public ResultadoDesconto AplicarDescontoTotal(Desconto desconto, decimal limiteOperadorPct, Liberacao? liberacao = null)
    {
        ArgumentNullException.ThrowIfNull(desconto);
        if (Status is not (StatusVenda.EmAndamento or StatusVenda.EmPagamento))
        {
            throw new RegraNegocioException("A venda não aceita desconto neste momento.");
        }

        ExigirSemPagamentos("dar desconto no total");
        var ativos = ItensAtivos.ToList();
        if (ativos.Count == 0)
        {
            throw new RegraNegocioException("Inclua itens antes de dar desconto no total.");
        }

        var bases = BasesRateio(ativos);
        var valor = desconto.ValorSobre(bases.Sum(b => b.Base));
        // O crédito dos cascos descontados (C11c) e a parcela do orçamento (F3-B63) já ocupam parte do total: o do
        // operador vem por cima deles.
        var maximo = Rateio.DescontoMaximo(bases) - DescontoCascos - DescontoOrcamento;
        if (valor <= 0m || valor > maximo)
        {
            throw new RegraNegocioException(
                $"O desconto no total deve ser maior que zero e no máximo R$ {NumeroBr.Dinheiro(Math.Max(0m, maximo))}.");
        }

        var medida = new MedidaDesconto(
            ativos.Sum(i => i.DescontoNoLimite) + ativos.Sum(i => i.ReducaoPrecoManual) + valor,
            ativos.Sum(i => i.ValorTabela),
            ativos.Count(i => i.DescontoNoLimite > 0m) + (desconto.Tipo == TipoDesconto.Percentual ? 1 : 0));
        var resultado = AvaliarLimite([medida], valor, limiteOperadorPct, liberacao);
        if (!resultado.Aplicado)
        {
            return resultado;
        }

        Atomico(() =>
        {
            _descontoTotalOperador = valor;
            DescontoTotalPct = desconto.Tipo == TipoDesconto.Percentual ? desconto.Valor : null;
            _tetoDescontoTotalPct = desconto.Tipo == TipoDesconto.Percentual
                ? TetoDoPercentual(medida, limiteOperadorPct)
                : Math.Max(limiteOperadorPct, medida.Percentual);
            Recalcular();
            if (resultado.PorLiberacao)
            {
                RegistrarLiberacao(liberacao!, AcaoLiberacao.DescontoTotal, null, resultado.PercentualPedido);
            }
        });
        return resultado;
    }

    /// <summary>Tira o desconto no total do operador; o dos cascos descontados (C11c) fica (sai pelo F11 › V com 0).</summary>
    public void RemoverDescontoTotal() => Atomico(() =>
    {
        if (_descontoTotalOperador == 0m && DescontoTotalPct is null && DescontoCascos > 0m)
        {
            throw new RegraNegocioException(
                "O desconto no total desta venda é só o dos cascos devolvidos: tire-o pelo F11 › Vasilhames (quantidade 0).");
        }

        _descontoTotalOperador = 0m;
        DescontoTotalPct = null;
        _tetoDescontoTotalPct = null;
        Recalcular();
    });

    /// <summary>Acréscimo no total em R$ (PDV 12.2, previsto para a PDV-2), rateado em <c>acrescimo_rateado</c>.</summary>
    public void AplicarAcrescimoTotal(decimal valor) => Atomico(() =>
    {
        ExigirStatus(StatusVenda.EmAndamento, "dar acréscimo");
        if (valor < 0m || !Arredondamento.CabeEm(valor, Arredondamento.CasasDinheiro))
        {
            throw new RegraNegocioException("Acréscimo inválido.");
        }

        if (valor > 0m && !ItensAtivos.Any())
        {
            throw new RegraNegocioException("Inclua itens antes de dar acréscimo.");
        }

        // Diminuir o acréscimo com pagamento lançado deixaria Σ pagamentos > total (sem troco nas formas não dinheiro).
        if (valor < AcrescimoTotal)
        {
            ExigirSemPagamentos("diminuir o acréscimo");
        }

        AcrescimoTotal = valor;
        Recalcular();
    });

    /// <summary>
    /// F6 › 3 Acréscimo no total (PDV 12.2; Fase 3, F3-B16): em % ou em R$, substitui o acréscimo anterior. O % vira valor
    /// na hora, com arred2(base × pct ÷ 100) sobre Σ(valor_bruto − desconto_item − desconto_promocao) (12.1; a venda não
    /// tem coluna do % do acréscimo), e fica fixo em R$ quando os itens mudam. Maior que zero e menor que essa base (o
    /// acréscimo de 100% ou mais é dedo que escorregou). Rateado em <c>acrescimo_rateado</c> (12.4); devolve o valor.
    /// </summary>
    public decimal AplicarAcrescimo(Desconto acrescimo)
    {
        ArgumentNullException.ThrowIfNull(acrescimo);
        ExigirStatus(StatusVenda.EmAndamento, "dar acréscimo");
        var ativos = ItensAtivos.ToList();
        if (ativos.Count == 0)
        {
            throw new RegraNegocioException("Inclua itens antes de dar acréscimo.");
        }

        var baseCalculo = BasesRateio(ativos).Sum(b => b.Base);
        var valor = acrescimo.ValorSobre(baseCalculo);
        if (valor <= 0m || valor >= baseCalculo)
        {
            throw new RegraNegocioException(
                $"O acréscimo deve ser maior que zero e menor que R$ {NumeroBr.Dinheiro(baseCalculo)} (o valor dos itens).");
        }

        AplicarAcrescimoTotal(valor);
        return valor;
    }

    /// <summary>F6 › 4 sem desconto do operador: tira o acréscimo no total (com pagamento lançado, só removendo-o antes).</summary>
    public void RemoverAcrescimoTotal() => Atomico(() =>
    {
        ExigirStatus(StatusVenda.EmAndamento, "remover o acréscimo");
        if (AcrescimoTotal == 0m)
        {
            throw new RegraNegocioException("A venda não tem acréscimo no total.");
        }

        AplicarAcrescimoTotal(0m);
    });

    /// <summary>
    /// Venda em andamento gravada sem sessão de caixa (a do terminal real da 1B, que montava venda sem caixa, D18) entra
    /// na sessão aberta antes de seguir (Fase 1C, C11a; SYNC 8.5): sem isso o <c>venda.finalizada</c> e o
    /// <c>venda.cancelada</c> B subiriam sem <c>sessao_caixa_id</c> e a nuvem os recusaria. Só sem pagamento ativo — a
    /// D18 não deixava pagar, então nada da gaveta fica de fora do fechamento.
    /// </summary>
    public void VincularSessaoCaixa(Guid sessaoCaixaId)
    {
        if (!Aberta)
        {
            throw new RegraNegocioException("Só a venda em andamento entra na sessão de caixa.");
        }

        if (SessaoCaixaId is not null)
        {
            throw new RegraNegocioException("A venda já é de uma sessão de caixa.");
        }

        if (sessaoCaixaId == Guid.Empty || PagamentosAtivos.Any())
        {
            throw new RegraNegocioException("A venda tem pagamento lançado sem sessão de caixa: cancele-a e refaça.");
        }

        SessaoCaixaId = sessaoCaixaId;
    }

    // ---------------------------------------------------------------- suspensão (PDV 22.3; F3-B23)

    /// <summary>A suspensão com pagamento eletrônico lançado (22.3): o cliente já pagou fora do caixa.</summary>
    public const string MensagemSuspensaoComEletronico =
        "Há pagamento em cartão ou PIX lançado: conclua a venda (ou remova o pagamento) antes de suspender.";

    /// <summary>A venda sem item ativo não se suspende: não há o que retomar.</summary>
    public const string MensagemSuspensaoSemItens = "Inclua ao menos um item antes de suspender a venda.";

    /// <summary>
    /// A suspensa com pagamento lançado (dinheiro, vale de papel) é de outra sessão: o valor está na gaveta daquela sessão,
    /// e recuperá-la aqui o contaria no fechamento errado.
    /// </summary>
    public const string MensagemRecuperarComPagamentoDeOutraSessao =
        "Esta venda suspensa tem pagamento lançado em outra sessão de caixa: ela não passa para esta sessão. Cancele-a pela lista (Del).";

    /// <summary>A venda está suspensa (PDV 22.3): fora da tela, à espera do <see cref="Recuperar"/>.</summary>
    public bool Suspensa => Status == StatusVenda.Suspensa;

    /// <summary>
    /// Suspende a venda em andamento (PDV 22.3; F3-B23): ela sai da tela com os itens, os descontos e os pagamentos não
    /// eletrônicos lançados, e o caixa fica livre para outro cliente. Recusada com pagamento eletrônico ativo (cartão ou
    /// PIX, aprovado ou pendente: o cliente já pagou fora do caixa) e sem item ativo. Na tela de pagamento, o preço
    /// parcelado confirmado sem o pagamento parcelado volta aos preços do <c>F8</c> antes (o tipo de antes do parcelado só
    /// existe para a venda da tela). O preço dos itens não muda: a recuperada segue como estava (F3-Q29 = (A)).
    /// </summary>
    public void Suspender() => Atomico(() =>
    {
        if (Status is not (StatusVenda.EmAndamento or StatusVenda.EmPagamento))
        {
            throw new RegraNegocioException("Só a venda em andamento pode ser suspensa.");
        }

        if (!ItensAtivos.Any())
        {
            throw new RegraNegocioException(MensagemSuspensaoSemItens);
        }

        if (PagamentosAtivos.Any(p => p.Eletronico))
        {
            throw new RegraNegocioException(MensagemSuspensaoComEletronico);
        }

        _ = VoltarDoPrecoParcelado();
        Status = StatusVenda.Suspensa;
    });

    /// <summary>A suspensa é de outra sessão de caixa que não <paramref name="sessaoCaixaId"/> (a recuperação pede a confirmação, 22.3).</summary>
    public bool DeOutraSessao(Guid? sessaoCaixaId) => sessaoCaixaId is { } sessao && SessaoCaixaId != sessao;

    /// <summary>
    /// Recupera a venda suspensa (PDV 22.3; F3-B23): volta à tela em andamento (o operador vai de novo ao <c>F10</c>), com
    /// os preços de quando foi suspensa (F3-Q29 = (A)). Passa a ser de quem recupera (<paramref name="operadorId"/>: quem
    /// conclui responde pela venda e pelo dinheiro) e, quando é de outra sessão, da sessão atual (22.3: a tela confirma
    /// antes) — só sem pagamento lançado, que é da gaveta da outra sessão
    /// (<see cref="MensagemRecuperarComPagamentoDeOutraSessao"/>). <paramref name="sessaoCaixaId"/> nulo (terminal sem
    /// caixa, demonstração) não muda a sessão.
    /// </summary>
    public void Recuperar(Guid operadorId, Guid? sessaoCaixaId) => Atomico(() =>
    {
        if (Status != StatusVenda.Suspensa)
        {
            throw new RegraNegocioException("Esta venda não está suspensa.");
        }

        if (DeOutraSessao(sessaoCaixaId) && PagamentosAtivos.Any())
        {
            throw new RegraNegocioException(MensagemRecuperarComPagamentoDeOutraSessao);
        }

        if (sessaoCaixaId is { } sessao)
        {
            SessaoCaixaId = sessao;
        }

        OperadorId = operadorId;
        Status = StatusVenda.EmAndamento;
    });

    // ---------------------------------------------------------------- limite de valor (PDV 29.3; F3-B24)

    /// <summary>
    /// O <paramref name="total"/> passa de "Limite de Valor de Vendas PDV" (<c>pdv.limite_valor_venda</c>; PDV 29.3; D15 =
    /// F3-Q27 (A)): o limite maior que zero e o total <b>acima</b> dele (igual passa). Nulo ou zero = sem limite.
    /// </summary>
    public static bool AcimaDoLimite(decimal total, decimal? limite) => limite is > 0m && total > limite.Value;

    /// <summary>
    /// A venda precisa da liberação do limite de valor para o <paramref name="total"/> (o <see cref="Total"/> quando nulo;
    /// o do preço parcelado antes de aplicá-lo): acima do limite e acima do já liberado (<see cref="LimiteValorLiberadoAte"/>).
    /// O total é o da venda: depois dos descontos (inclusive o dos cascos) e dos acréscimos.
    /// </summary>
    public bool ExigeLiberacaoLimiteValor(decimal? limite, decimal? total = null)
    {
        var valor = total ?? Total;
        return AcimaDoLimite(valor, limite) && !(LimiteValorLiberadoAte is { } liberado && valor <= liberado);
    }

    /// <summary>
    /// Libera a venda acima do limite de valor até <paramref name="total"/> (o <see cref="Total"/> de agora, ou o do preço
    /// parcelado que vai ser aplicado; nunca abaixo do total de agora). Com a <paramref name="liberacao"/> do supervisor (o
    /// motivo validado), grava a linha <c>limite_valor</c> da venda toda; sem ela (o operador com
    /// <c>pdv.venda.exceder_limite_valor</c>), só o total liberado. Só na venda em andamento ou em pagamento.
    /// </summary>
    public void LiberarLimiteValor(decimal total, Liberacao? liberacao) => Atomico(() =>
    {
        if (Status is not (StatusVenda.EmAndamento or StatusVenda.EmPagamento))
        {
            throw new RegraNegocioException("Só a venda em andamento pode ser liberada acima do limite de valor.");
        }

        if (total < Total)
        {
            throw new RegraNegocioException("O total liberado não pode ser menor que o total da venda.");
        }

        if (liberacao is not null)
        {
            if (string.IsNullOrWhiteSpace(liberacao.Motivo) || liberacao.Motivo.Trim().Length > MotivoLiberacaoMaximo)
            {
                throw new RegraNegocioException($"Informe o motivo da liberação (até {MotivoLiberacaoMaximo} caracteres).");
            }

            RegistrarLiberacao(liberacao, AcaoLiberacao.LimiteValor, null, null);
        }

        LimiteValorLiberadoAte = Math.Max(total, LimiteValorLiberadoAte ?? 0m);
    });

    // ---------------------------------------------------------------- pagamento

    /// <summary>F10 Concluir venda: abre a tela de pagamento (precisa de ao menos um item não cancelado).</summary>
    public void IniciarPagamento()
    {
        ExigirStatus(StatusVenda.EmAndamento, "ir para o pagamento");
        if (!ItensAtivos.Any())
        {
            throw new RegraNegocioException("Inclua ao menos um item antes de concluir a venda.");
        }

        Status = StatusVenda.EmPagamento;
        // O parcelado confirmado sem o pagamento parcelado não passa de uma ida ao pagamento para outra (F3-B18).
        _ = VoltarDoPrecoParcelado();
    }

    /// <summary>Esc na tela de pagamento: volta aos itens mantendo os pagamentos não eletrônicos lançados.</summary>
    public void VoltarParaItens()
    {
        ExigirStatus(StatusVenda.EmPagamento, "voltar aos itens");
        Status = StatusVenda.EmAndamento;
        // O parcelado fica só com o pagamento parcelado lançado (F3-B18): a confirmação sem ele (a liberação da forma
        // recusada, por exemplo) volta aos preços do F8.
        _ = VoltarDoPrecoParcelado();
    }

    /// <summary>
    /// Em pagamento e com o total já pago: só falta finalizar (0.14.1, README › decisão 120). O caixa que caiu entre o último
    /// pagamento e a finalização, ou a finalização recusada, volta neste estado, e o F10 ou o Enter finalizam.
    /// </summary>
    public bool Quitada => Status == StatusVenda.EmPagamento && PagamentosAtivos.Any() && Falta <= 0m;

    /// <summary>Padrão do <c>pdv.troco_maximo</c> (PDV 16.4): acima dele, o troco pede a confirmação na tecla S.</summary>
    public const decimal TrocoMaximoPadrao = 500m;

    /// <summary>
    /// O troco que nenhuma confirmação aceita (0.14.1, README › decisão 119): acima de R$ 99.999,99 o valor recebido não é
    /// dinheiro contado, é o leitor que bipou um código de barras no campo do valor.
    /// </summary>
    public const decimal TrocoTeto = 99_999.99m;

    /// <summary>A forma com "Exige pessoa" (16.2) só entra com o cliente cadastrado; a tela confere antes de cobrar.</summary>
    public void ExigirClienteDaForma(FormaPagamentoInfo forma)
    {
        ArgumentNullException.ThrowIfNull(forma);
        if (forma.ExigePessoa && ClienteId is null)
        {
            throw new RegraNegocioException($"A forma {forma.Descricao} exige o cliente cadastrado: identifique-o com F5.");
        }
    }

    /// <summary>Quanto do valor informado é aplicado à venda e quanto vira troco (PDV 16.4), sem lançar.</summary>
    public (decimal ValorAplicado, decimal Troco) PreverPagamento(FormaPagamentoInfo forma, decimal valorInformado)
    {
        ArgumentNullException.ThrowIfNull(forma);
        if (forma.Fluxo == FluxoPagamento.Indisponivel)
        {
            throw new RegraNegocioException($"A forma {forma.Descricao} ainda não é aceita neste caixa.");
        }

        if (valorInformado <= 0m || !Arredondamento.CabeEm(valorInformado, Arredondamento.CasasDinheiro))
        {
            throw new RegraNegocioException("Informe um valor maior que zero, com até 2 casas decimais.");
        }

        var falta = Falta;
        if (falta <= 0m)
        {
            throw new RegraNegocioException("A venda já está quitada. Pressione F10 para finalizar.");
        }

        // A baixa interna (PDV 16.14; F3-B52) não se mistura com outra forma, nos dois sentidos: a nuvem a aplicaria como venda
        // comum, com o alerta BAIXA_INTERNA_MISTURADA (F3-B51), e o caixa contaria um dinheiro que não entrou.
        if (forma.Fluxo == FluxoPagamento.BaixaInterna)
        {
            if (PagamentosAtivos.Any())
            {
                throw new RegraNegocioException(MensagemBaixaInternaMisturada);
            }

            if (MotivoBaixaInternaRecusada() is { } recusa)
            {
                throw new RegraNegocioException(recusa);
            }

            if (valorInformado != falta)
            {
                throw new RegraNegocioException($"A baixa interna vale pelo total da venda: R$ {NumeroBr.Dinheiro(falta)}.");
            }

            return (falta, 0m);
        }

        if (PagamentosAtivos.Any(p => p.TipoForma == RegrasFormaPagamento.TipoBaixaInterna))
        {
            throw new RegraNegocioException(MensagemBaixaInternaMisturada);
        }

        if (forma.RestringeIdadeMinima)
        {
            var maximo = MaximoFormasRestritas();
            if (Math.Min(valorInformado, falta) > maximo)
            {
                throw new RegraNegocioException(MensagemRestricaoIdade(forma.Descricao, maximo));
            }
        }

        if (valorInformado <= falta)
        {
            return (valorInformado, 0m);
        }

        // O23 do dono: troco só na forma que dá troco (dinheiro); cartão e PIX não passam do total.
        if (!forma.DaTroco)
        {
            throw new RegraNegocioException($"O valor excede o total e a forma {forma.Descricao} não permite troco.");
        }

        var troco = valorInformado - falta;
        if (troco > TrocoTeto)
        {
            throw new RegraNegocioException(
                $"O valor recebido (R$ {NumeroBr.Dinheiro(valorInformado)}) é alto demais: parece um código de barras lido no campo do valor. Confira e digite de novo.");
        }

        return (falta, troco);
    }

    /// <summary>
    /// Quanto as formas com <c>restringe_idade_minima</c> (VA/VR) ainda podem pagar (MD 3.10.1; ERP 10.2): o
    /// <c>valor_liquido</c> dos itens ativos sem idade mínima menos o que outras formas restritas já pagaram. O item de
    /// produto sem o cadastro registrado na venda conta como restrito.
    /// </summary>
    public decimal MaximoFormasRestritas() =>
        Math.Max(0m, ValorItensSemIdadeMinima() - PagamentosAtivos.Where(p => p.RestringeIdadeMinima).Sum(p => p.Valor));

    private decimal ValorItensSemIdadeMinima() =>
        ItensAtivos.Where(i => _produtos.TryGetValue(i.ProdutoId, out var r) && !r.Produto.RestritoPorIdade).Sum(i => i.ValorLiquido);

    /// <summary>Recusa do valor acima do máximo da forma restrita (texto da MD 3.10.1).</summary>
    public static string MensagemRestricaoIdade(string forma, decimal maximo) =>
        $"{forma} não pode pagar bebida alcoólica: máximo R$ {NumeroBr.Dinheiro(maximo)}.";

    /// <summary>
    /// Lança um pagamento (PDV 16). <paramref name="detalhe"/> leva os dados do POS (bandeira obrigatória, O9c);
    /// <paramref name="pix"/>, a confirmação manual do PIX (16.7), que vira a linha de <c>cobrancas_pix</c> ligada ao
    /// pagamento; <paramref name="liberacao"/>, o supervisor que liberou a forma (C8b) ou a confirmação do PIX (O9b): vira
    /// o <c>autorizado_por_id</c> do pagamento e uma linha de <c>liberacoes</c> (<c>pix_manual</c> ou
    /// <c>forma_pagamento</c>), no último passo da operação atômica. Com a <paramref name="oferta"/> aceita
    /// (<see cref="PreverPromocaoDaForma"/>), a promoção da forma entra junto com o pagamento, que tem de quitar a venda.
    /// O <paramref name="vale"/> é o vale-troca já lido e conferido pelo serviço (16.11; F3-B46): obrigatório na forma
    /// <c>vale</c>, paga no máximo o saldo dele e o que falta, sem troco, e uma vez só por venda.
    /// </summary>
    public PagamentoVenda LancarPagamento(
        FormaPagamentoInfo forma,
        decimal valorInformado,
        DateTimeOffset agora,
        DetalhePagamento? detalhe = null,
        ConfirmacaoPix? pix = null,
        Liberacao? liberacao = null,
        OfertaFormaPagamento? oferta = null,
        Vales.ValeParaPagamento? vale = null) =>
        Atomico(() =>
        {
            var d = detalhe ?? DetalhePagamento.Vazio;
            if (forma.Fluxo == FluxoPagamento.BaixaInterna)
            {
                // O motivo vai junto com o pagamento, na mesma operação (LancarBaixaInterna).
                throw new RegraNegocioException("Informe o motivo da baixa interna.");
            }

            if (forma.Fluxo == FluxoPagamento.Vale)
            {
                if (vale is null)
                {
                    throw new RegraNegocioException("Leia ou digite o código do vale (VC…).");
                }

                if (PagamentosAtivos.Any(p => p.ValeId == vale.Id))
                {
                    throw new RegraNegocioException($"O vale {vale.Codigo} já está nesta venda.");
                }

                Vales.RegrasVale.ValidarValor(valorInformado, vale.Saldo, Falta);
                d = d with { ValeId = vale.Id };
            }
            else if (vale is not null || d.ValeId is not null)
            {
                throw new RegraNegocioException($"A forma {forma.Descricao} não recebe vale.");
            }

            if (liberacao is not null)
            {
                if (string.IsNullOrWhiteSpace(liberacao.Motivo) || liberacao.Motivo.Trim().Length > MotivoLiberacaoMaximo)
                {
                    throw new RegraNegocioException($"Informe o motivo da liberação (até {MotivoLiberacaoMaximo} caracteres).");
                }

                d = d with { AutorizadoPorId = liberacao.SupervisorId };
            }

            if (oferta is not null)
            {
                AplicarOferta(oferta, forma, d.Parcelas);
            }

            var pagamento = LancarPagamentoInterno(forma, valorInformado, agora, d, pix, vale?.PagamentoVendaId);
            if (oferta is not null && Falta > 0m)
            {
                throw new RegraNegocioException($"O desconto de {forma.Descricao} vale só com a venda inteira paga nela: falta R$ {NumeroBr.Dinheiro(Falta)}.");
            }

            if (liberacao is not null)
            {
                _liberacoes.Add(new LiberacaoVenda(
                    IdGerador.Novo(), forma.Fluxo == FluxoPagamento.PixManual ? AcaoLiberacao.PixManual : AcaoLiberacao.FormaPagamento, null, null,
                    liberacao.SupervisorId, liberacao.Motivo.Trim(), liberacao.ConcedidaEm));
            }

            return pagamento;
        });

    /// <summary>
    /// A baixa interna como a tela a mostra quando uma forma <c>consumo_interno</c> já está lançada (F3-B52): a outra forma
    /// não entra, e a baixa não entra com outra forma.
    /// </summary>
    public const string MensagemBaixaInternaComDesconto = "Remova o desconto (ou o acréscimo) para lançar a baixa interna.";

    /// <summary>
    /// O preço do item abaixado à mão (Ctrl+F6 ou o preço digitado abaixo da tabela; F3-B16): o Core o trata como desconto
    /// manual (entra no teto de desconto), e a baixa o recusa como recusa o desconto.
    /// </summary>
    public const string MensagemBaixaInternaComPrecoReduzido =
        "Volte o preço de tabela do item (Ctrl+F6) para lançar a baixa interna: o preço abaixado à mão conta como desconto.";

    public const string MensagemBaixaInternaMisturada =
        "A baixa interna não se mistura com outra forma: ela vale sozinha pelo total. Remova o pagamento lançado (Del) antes.";

    /// <summary>
    /// A venda é uma baixa interna (PDV 16.14; F3-B52; a mesma regra da nuvem, F3-B51): tem pagamento ativo e todos são da
    /// forma <c>consumo_interno</c>. Sai pelo comprovante próprio, fica fora do fechamento e do resumo de vendas e, no
    /// cancelamento, não devolve dinheiro.
    /// </summary>
    public bool BaixaInterna => PagamentosAtivos.Any() && PagamentosAtivos.All(p => p.TipoForma == RegrasFormaPagamento.TipoBaixaInterna);

    /// <summary>
    /// Por que a venda, como está, não pode ser lançada como baixa interna (PDV 16.14; F3-B52), ou nulo: o desconto ou o
    /// acréscimo <b>manual</b> (a baixa vale pelo custo, e o desconto do operador mudaria só o número da tela), o preço do item
    /// abaixado à mão (<see cref="ItemVenda.ReducaoPrecoManual"/>: o Ctrl+F6 ou o preço digitado abaixo da tabela, que o Core
    /// conta como desconto manual no teto), o crédito do casco excedente, o vazio trazido e o casco emprestado (o caixa não
    /// manda à nuvem uma baixa com cascos que entram ou saem; se chegar, a nuvem aplica com o tipo próprio, F3-B51). A
    /// promoção automática (<see cref="ItemVenda.DescontoPromocao"/>) é aceita: não mexe no preço da baixa, que vale pelo
    /// custo e fica fora das vendas; o preço manual acima da tabela e o preço digitado do produto sem preço também (não
    /// reduzem nada).
    /// </summary>
    public string? MotivoBaixaInternaRecusada()
    {
        if (ItensAtivos.Any(i => i.DescontoItem > 0m) || DescontoTotal - DescontoCascos > 0m || AcrescimoTotal > 0m)
        {
            return MensagemBaixaInternaComDesconto;
        }

        if (ItensAtivos.Any(i => i.ReducaoPrecoManual > 0m))
        {
            return MensagemBaixaInternaComPrecoReduzido;
        }

        if (TotalEmprestados > 0)
        {
            return "A baixa interna não leva casco emprestado: tire o empréstimo dos cascos (F3 no item) antes.";
        }

        if (_cascosDescontados.Count > 0)
        {
            return "A baixa interna não leva crédito de casco: tire o desconto pelos cascos (F11 › V) antes.";
        }

        if (ResumoVasilhames().Any(r => r.Devolvidos > 0m))
        {
            return "A baixa interna não recebe vazio trazido: tire os cascos trazidos do item (F3 no item) antes.";
        }

        return null;
    }

    /// <summary>
    /// Lança a baixa interna (PDV 16.14; F3-B52): a forma <c>consumo_interno</c> pelo total, sozinha, sem troco, com o
    /// <paramref name="motivo"/> (3 a 255 sem as pontas, <see cref="ValidarMotivoBaixaInterna"/>) gravado em
    /// <see cref="Observacao"/> no mesmo passo (o <c>FabricaEventos</c> já o manda em <c>vendas.observacao</c>). A
    /// <paramref name="liberacao"/> do supervisor vira o <c>autorizado_por_id</c> e a linha de <c>liberacoes</c> da
    /// <paramref name="acaoLiberacao"/>: <see cref="AcaoLiberacao.ConsumoInterno"/> quando faltou ao operador
    /// <c>pdv.pagamento.consumo_interno</c> (o supervisor tem a permissão), ou <see cref="AcaoLiberacao.FormaPagamento"/>
    /// quando o operador a tem e a liberação veio só da forma com senha (como no pagamento comum: o supervisor pode não ter
    /// a permissão da baixa). Remover o pagamento limpa o motivo.
    /// </summary>
    public PagamentoVenda LancarBaixaInterna(
        FormaPagamentoInfo forma, string? motivo, DateTimeOffset agora, Liberacao? liberacao = null, string acaoLiberacao = AcaoLiberacao.ConsumoInterno) =>
        Atomico(() =>
        {
            ArgumentNullException.ThrowIfNull(forma);
            if (forma.Fluxo != FluxoPagamento.BaixaInterna)
            {
                throw new RegraNegocioException($"A forma {forma.Descricao} não é de baixa interna.");
            }

            if (acaoLiberacao is not (AcaoLiberacao.ConsumoInterno or AcaoLiberacao.FormaPagamento))
            {
                throw new ArgumentException($"A liberação da baixa interna é {AcaoLiberacao.ConsumoInterno} ou {AcaoLiberacao.FormaPagamento}.", nameof(acaoLiberacao));
            }

            var texto = ValidarMotivoBaixaInterna(motivo);
            var d = DetalhePagamento.Vazio;
            if (liberacao is not null)
            {
                if (string.IsNullOrWhiteSpace(liberacao.Motivo) || liberacao.Motivo.Trim().Length > MotivoLiberacaoMaximo)
                {
                    throw new RegraNegocioException($"Informe o motivo da liberação (até {MotivoLiberacaoMaximo} caracteres).");
                }

                d = d with { AutorizadoPorId = liberacao.SupervisorId };
            }

            var pagamento = LancarPagamentoInterno(forma, Falta, agora, d, null);
            Observacao = texto;
            if (liberacao is not null)
            {
                _liberacoes.Add(new LiberacaoVenda(
                    IdGerador.Novo(), acaoLiberacao, null, null, liberacao.SupervisorId, liberacao.Motivo.Trim(), liberacao.ConcedidaEm));
            }

            return pagamento;
        });

    /// <summary>O motivo da baixa interna (F3-B52): de 3 a 255 caracteres sem os espaços das pontas; devolve o texto aparado.</summary>
    public static string ValidarMotivoBaixaInterna(string? motivo)
    {
        var texto = (motivo ?? string.Empty).Trim();
        if (texto.Length is < MotivoBaixaInternaMinimo or > MotivoBaixaInternaMaximo)
        {
            throw new RegraNegocioException(
                $"Informe o motivo da baixa interna (de {MotivoBaixaInternaMinimo} a {MotivoBaixaInternaMaximo} caracteres), por exemplo \"lata amassada\".");
        }

        return texto;
    }

    private PagamentoVenda LancarPagamentoInterno(
        FormaPagamentoInfo forma, decimal valorInformado, DateTimeOffset agora, DetalhePagamento detalhe, ConfirmacaoPix? pix, Guid? idReservado = null)
    {
        ExigirStatus(StatusVenda.EmPagamento, "lançar pagamento");
        if (detalhe.Parcelas <= 1)
        {
            // O preço parcelado confirmado só vale com o pagamento em parcelas (F3-B18): o lançamento à vista que vem depois
            // dele (a maquininha recusou e o operador trocou de forma) volta os preços antes de medir o valor.
            _ = VoltarDoPrecoParcelado();
        }

        if (PagamentosAtivos.Count() >= MaximoPagamentos)
        {
            throw new RegraNegocioException($"Máximo de {MaximoPagamentos} pagamentos por venda.");
        }

        var (valor, troco) = PreverPagamento(forma, valorInformado);
        if (forma.ExigeSupervisor && detalhe.AutorizadoPorId is null)
        {
            throw new RegraNegocioException($"A forma {forma.Descricao} exige a liberação do supervisor.");
        }

        ExigirClienteDaForma(forma);
        if (forma.Fluxo == FluxoPagamento.Pos && detalhe.Bandeira is null)
        {
            throw new RegraNegocioException("Informe a bandeira do cartão aprovado na maquininha.");
        }

        if (forma.Fluxo == FluxoPagamento.PixManual && pix is null)
        {
            throw new RegraNegocioException("Confirme o PIX no app do banco da loja (nome de quem pagou e horário).");
        }

        // O pagamento em vale com reserva online usa o id da reserva (F3-B46), sem repetir um que a venda já tem.
        if (idReservado is { } reservado && _pagamentos.Any(p => p.Id == reservado))
        {
            throw new RegraNegocioException("Esta reserva do vale já foi usada: leia o vale de novo.");
        }

        var id = idReservado ?? IdGerador.Novo();
        if (pix is not null)
        {
            var cobranca = new CobrancaPixVenda(IdGerador.Novo(), pix.Txid, valor, pix.QrcodePayload, pix.PagaEm, pix.PagadorNome, id);
            _cobrancasPix.Add(cobranca);
            detalhe = detalhe with { PixCobrancaId = cobranca.Id };
        }

        var pagamento = new PagamentoVenda(
            id: id,
            sequencia: _pagamentos.Count == 0 ? 1 : _pagamentos.Max(p => p.Sequencia) + 1,
            formaPagamentoId: forma.Id,
            descricaoForma: forma.Descricao,
            meioPagamentoFiscal: forma.MeioPagamentoFiscal,
            tipoForma: forma.TipoForma,
            valor: valor,
            valorRecebido: forma.DaTroco ? valorInformado : null,
            troco: troco,
            status: StatusPagamento.Aprovado,
            lancaQuitada: forma.LancaQuitada,
            taxaPct: forma.TaxaPct,
            parcelas: detalhe.Parcelas,
            dataPagamento: DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(agora, _fuso).DateTime),
            detalhe: detalhe,
            restringeIdadeMinima: forma.RestringeIdadeMinima,
            exigePessoa: forma.ExigePessoa);
        _pagamentos.Add(pagamento);
        Recalcular(promocoes: ModoPromocoes.Manter);
        return pagamento;
    }

    /// <summary>
    /// Os pagamentos em vale ativos (16.11; F3-B46): a reserva online de cada um, o <c>movimentos_vale</c> da utilização
    /// na finalização e o <c>venda.finalizada</c> v3 obrigatório.
    /// </summary>
    public IEnumerable<PagamentoVenda> PagamentosEmVale => PagamentosAtivos.Where(p => p.ValeId is not null);

    /// <summary>Del na tela de pagamento: livre para dinheiro/POS/PIX manual (fica gravado como cancelado).</summary>
    public void RemoverPagamento(int sequencia) => Atomico(() =>
    {
        if (!Aberta)
        {
            throw new RegraNegocioException("A venda não está aberta.");
        }

        var pagamento = _pagamentos.FirstOrDefault(p => p.Sequencia == sequencia && p.Ativo)
                        ?? throw new RegraNegocioException($"Pagamento {sequencia} não encontrado.");
        pagamento.Status = StatusPagamento.Cancelado;
        CancelarCobrancas(pagamento.Id);
        // O motivo da baixa interna sai com ela (F3-B52): a venda que segue em outra forma não leva o texto da baixa.
        if (pagamento.TipoForma == RegrasFormaPagamento.TipoBaixaInterna)
        {
            Observacao = null;
        }

        // Remover o pagamento parcelado volta os preços e o tipo do F8 (PDV 11.2; F3-B18); o da forma com promoção tira o
        // desconto dela (F3-Q9, D80).
        if (!VoltarDoPrecoParcelado())
        {
            Recalcular(promocoes: _formaPromocao is null ? ModoPromocoes.Manter : ModoPromocoes.UltimaInclusao);
        }
    });

    /// <summary>A cobrança PIX do pagamento removido (ou da venda cancelada) fica <c>cancelada</c> no payload.</summary>
    private void CancelarCobrancas(Guid? pagamentoId)
    {
        foreach (var cobranca in _cobrancasPix.Where(c => pagamentoId is null || c.PagamentoVendaId == pagamentoId))
        {
            cobranca.Status = StatusCobrancaPix.Cancelada;
        }
    }

    /// <summary>Finaliza (PDV 17.1): pago = total. Depois disso a venda é um documento imutável.</summary>
    public void Finalizar(DateTimeOffset agora, Guid eventoFinalizacaoId) => Atomico(() =>
    {
        ExigirStatus(StatusVenda.EmPagamento, "finalizar");
        Recalcular(promocoes: ModoPromocoes.Manter);
        if (!ItensAtivos.Any())
        {
            throw new RegraNegocioException("A venda não tem itens.");
        }

        if (Pago > Total)
        {
            throw new RegraNegocioException(
                $"Os pagamentos (R$ {NumeroBr.Dinheiro(Pago)}) passam do total (R$ {NumeroBr.Dinheiro(Total)}). Remova um pagamento e lance de novo.");
        }

        if (Pago != Total)
        {
            throw new RegraNegocioException($"Falta R$ {NumeroBr.Dinheiro(Falta)}.");
        }

        // De novo na finalização: um item sem idade mínima cancelado depois do VA/VR (Esc › itens) não deixa o vale pagar
        // a bebida (MD 3.10.1), e o pagamento que exige pessoa não sobe sem o cliente (16.2; MD 3.11.4).
        var restritos = PagamentosAtivos.Where(p => p.RestringeIdadeMinima).ToList();
        if (restritos.Count > 0 && restritos.Sum(p => p.Valor) > ValorItensSemIdadeMinima())
        {
            throw new RegraNegocioException(
                MensagemRestricaoIdade(restritos[0].DescricaoForma, ValorItensSemIdadeMinima()) + " Remova o pagamento e lance de novo.");
        }

        if (ClienteId is null && PagamentosAtivos.FirstOrDefault(p => p.ExigePessoa) is { } comPessoa)
        {
            throw new RegraNegocioException($"A forma {comPessoa.DescricaoForma} exige o cliente cadastrado: identifique-o com F5.");
        }

        // De novo na finalização (F3-B52): a venda mudou depois da baixa lançada (o Esc volta aos itens com ela) e não é mais
        // uma baixa interna limpa; o Del tira o pagamento.
        if (PagamentosAtivos.Any(p => p.TipoForma == RegrasFormaPagamento.TipoBaixaInterna))
        {
            if (!BaixaInterna)
            {
                throw new RegraNegocioException(MensagemBaixaInternaMisturada);
            }

            if (MotivoBaixaInternaRecusada() is { } recusa)
            {
                throw new RegraNegocioException(recusa + " Remova a baixa (Del) e lance de novo.");
            }

            _ = ValidarMotivoBaixaInterna(Observacao);
        }

        Status = StatusVenda.Finalizada;
        FinalizadaEm = agora;
        DiaOperacional = Comum.DiaOperacional.Calcular(agora, _fuso, _horaCorte);
        EventoFinalizacaoId = eventoFinalizacaoId;
        StatusFiscal = Vendas.StatusFiscal.NaoAplicavel;
    });

    /// <summary>Cancela a venda em andamento (PDV 13.2). O número não é reutilizado.</summary>
    public void Cancelar(Guid operadorId, string motivo, DateTimeOffset agora, Guid? autorizadoPorId = null) => Atomico(() =>
    {
        if (Status is not (StatusVenda.EmAndamento or StatusVenda.EmPagamento or StatusVenda.Suspensa))
        {
            throw new RegraNegocioException("Só a venda em andamento pode ser cancelada aqui.");
        }

        var texto = ValidarMotivoCancelamento(motivo);
        foreach (var pagamento in PagamentosAtivos.ToList())
        {
            pagamento.Status = StatusPagamento.Cancelado;
        }

        CancelarCobrancas(null);

        Status = StatusVenda.Cancelada;
        CanceladaEm = agora;
        CanceladaPorId = operadorId;
        CancelamentoAutorizadoPorId = autorizadoPorId;
        MotivoCancelamento = texto;
        CancelamentoOrigem = "pdv";
        DiaOperacional = Comum.DiaOperacional.Calcular(IniciadaEm, _fuso, _horaCorte);
        Recalcular(promocoes: ModoPromocoes.Manter);
    });

    /// <summary>
    /// O6 do dono: texto livre de 15 a 255 caracteres sem os espaços das pontas, nas duas formas do cancelamento. Devolve
    /// o texto aparado (o gravado e o do payload).
    /// </summary>
    public static string ValidarMotivoCancelamento(string? motivo)
    {
        var texto = (motivo ?? string.Empty).Trim();
        if (texto.Length is < MotivoCancelamentoMinimo or > MotivoCancelamentoMaximo)
        {
            throw new RegraNegocioException(
                $"Informe o motivo do cancelamento (de {MotivoCancelamentoMinimo} a {MotivoCancelamentoMaximo} caracteres).");
        }

        return texto;
    }

    /// <summary>Mensagem da venda de outra sessão (O6 do dono): depois do fechamento, só o ERP cancela (Fase 3).</summary>
    public const string MensagemCancelamentoForaDaSessao =
        "Só as vendas da sessão de caixa aberta são canceladas no caixa; as das sessões fechadas, só pelo ERP.";

    /// <summary>
    /// Mensagem da venda cujo <c>venda.finalizada</c> foi descartado na fila de decisão do ERP (<c>resultado.descartado</c>,
    /// SYNC 9.9): a nuvem não tem a venda, e o <c>venda.cancelada</c> forma A cairia em erro permanente.
    /// </summary>
    public const string MensagemCancelamentoDescartada =
        "Venda descartada no ERP (fila de decisão): a nuvem não tem esta venda e o caixa não a cancela.";

    /// <summary>
    /// Cancela a venda <b>finalizada</b> (PDV 13.3; Fase 1C, bloco C11b; <c>venda.cancelada</c> forma A): só as da sessão
    /// de caixa ainda aberta (O6 do dono; <paramref name="sessaoCaixaAbertaId"/>). Cada pagamento aprovado volta como o
    /// operador escolheu (<paramref name="escolhas"/>, por pagamento; sem a escolha, o padrão de
    /// <see cref="RegrasEstorno"/>), fica <c>estornado</c>, e os estornos efetivados viram uma linha <c>estorno_venda</c>
    /// por forma na sessão do cancelamento: a devolução em dinheiro de um cartão/PIX (O22) vai na forma
    /// <paramref name="formaDinheiroId"/>. Os totais, o dia operacional e os itens ficam como na finalização (o
    /// documento é imutável; o estorno do estoque é da nuvem, SYNC 10.4). A PIX devolvida fica com a cobrança
    /// <c>devolvida</c>.
    /// </summary>
    public CancelamentoFinalizada CancelarFinalizada(
        Guid canceladaPorId,
        string motivo,
        DateTimeOffset agora,
        Guid sessaoCaixaAbertaId,
        Guid formaDinheiroId,
        IReadOnlyDictionary<Guid, string>? escolhas = null,
        Guid? autorizadoPorId = null) => Atomico(() =>
    {
        if (Status == StatusVenda.Cancelada)
        {
            throw new RegraNegocioException($"A venda {NumeroExibicao} já está cancelada.");
        }

        if (Status != StatusVenda.Finalizada)
        {
            throw new RegraNegocioException("Só a venda finalizada é cancelada pela gestão de vendas.");
        }

        if (SessaoCaixaId is null || SessaoCaixaId != sessaoCaixaAbertaId)
        {
            throw new RegraNegocioException(MensagemCancelamentoForaDaSessao);
        }

        var texto = ValidarMotivoCancelamento(motivo);
        var aprovados = _pagamentos.Where(p => p.Status == StatusPagamento.Aprovado).OrderBy(p => p.Sequencia).ToList();
        var estornos = new List<EstornoEscolhido>();
        var porForma = new List<(Guid Forma, decimal Valor)>();
        foreach (var pagamento in aprovados)
        {
            var estorno = escolhas?.GetValueOrDefault(pagamento.Id) ?? RegrasEstorno.Padrao(pagamento);
            if (RegrasEstorno.Opcoes(pagamento).All(o => o.Estorno != estorno))
            {
                throw new RegraNegocioException($"Estorno inválido para o pagamento {pagamento.Sequencia} ({pagamento.DescricaoForma}).");
            }

            estornos.Add(new EstornoEscolhido(pagamento.Id, pagamento.Sequencia, pagamento.DescricaoForma, pagamento.Valor, estorno));
            if (EstornoPagamento.GeraMovimento(estorno))
            {
                porForma.Add((estorno == EstornoPagamento.DevolvidoEmDinheiro ? formaDinheiroId : pagamento.FormaPagamentoId, pagamento.Valor));
            }
        }

        foreach (var (pagamento, estorno) in aprovados.Zip(estornos))
        {
            pagamento.Status = StatusPagamento.Estornado;
            if (estorno.Estorno == EstornoPagamento.PixDevolucaoManual)
            {
                foreach (var cobranca in _cobrancasPix.Where(c => c.PagamentoVendaId == pagamento.Id))
                {
                    cobranca.Status = StatusCobrancaPix.Devolvida;
                }
            }
        }

        Status = StatusVenda.Cancelada;
        CanceladaEm = agora;
        CanceladaPorId = canceladaPorId;
        CancelamentoAutorizadoPorId = autorizadoPorId;
        MotivoCancelamento = texto;
        CancelamentoOrigem = "pdv";
        // Uma linha por forma, na ordem em que a forma aparece nos pagamentos (o dinheiro devolvido de vários
        // pagamentos soma na mesma linha).
        var movimentos = porForma
            .GroupBy(m => m.Forma)
            .Select(g => new EstornoPorForma(g.Key, g.Sum(m => m.Valor)))
            .ToList();
        return new CancelamentoFinalizada(sessaoCaixaAbertaId, estornos, movimentos);
    });

    /// <summary>
    /// Vazios trazidos pelo cliente nesta venda (bloco <c>vasilhames</c>, 10.12): na venda cancelada com
    /// <c>pdv.cancelamento_devolve_vazios</c> (D29), o caixa devolve esses cascos ao cliente. Precisa dos produtos
    /// registrados (o casco do produto cheio vem do cadastro).
    /// </summary>
    public IReadOnlyList<ResumoVasilhame> VaziosTrazidos() => ResumoVasilhames().Where(r => r.Devolvidos > 0m).ToList();

    // ---------------------------------------------------------------- cliente (PDV 14.1, 14.2; O8 do dono)

    /// <summary><c>vendas.nome_nota</c>: até 60 caracteres (14.1).</summary>
    public const int NomeNotaMaximo = 60;

    /// <summary>
    /// CPF/CNPJ na nota e/ou cliente cadastrado (F5, a qualquer momento antes da finalização). O documento chega sem
    /// máscara e com os dígitos verificadores já conferidos pelo caixa (Fiscal); aqui vale o formato do
    /// <c>ck_vendas_cpf_cnpj_nota</c> (11 dígitos ou CNPJ alfanumérico de 14). O cliente do espelho (<c>cliente_id</c>)
    /// aciona a relevância <c>compra</c> na nuvem; o nome é opcional. Nada disso muda valores.
    /// </summary>
    /// <remarks>
    /// Trocar o cliente cadastrado com cascos emprestados (F3-B40; D209) os volta a cobrados, com aviso; o
    /// <paramref name="agora"/> é a hora da inclusão do item do casco (a da última inclusão, sem ele).
    /// </remarks>
    public void IdentificarCliente(string? cpfCnpj, string? nome, Guid? clienteId, DateTimeOffset? agora = null) => Atomico(() =>
    {
        if (!Aberta)
        {
            throw new RegraNegocioException("Não há venda em andamento para identificar o cliente.");
        }

        var documento = string.IsNullOrWhiteSpace(cpfCnpj) ? null : cpfCnpj.Trim().ToUpperInvariant();
        if (documento is not null && !DocumentoValido(documento))
        {
            throw new RegraNegocioException("CPF (11 dígitos) ou CNPJ (14) inválido.");
        }

        var texto = string.IsNullOrWhiteSpace(nome) ? null : nome.Trim();
        if (texto is { Length: > NomeNotaMaximo })
        {
            throw new RegraNegocioException($"Nome na nota: até {NomeNotaMaximo} caracteres.");
        }

        if (documento is null && clienteId is null)
        {
            throw new RegraNegocioException("Informe o CPF/CNPJ ou escolha o cliente.");
        }

        if (clienteId != ClienteId)
        {
            ExigirClienteSemPagamentoComPessoa();
            VoltarEmprestadosACobrados(agora ?? UltimaInclusaoEm);
        }

        CpfCnpjNota = documento;
        NomeNota = texto;
        ClienteId = clienteId;
    });

    /// <summary>
    /// <c>F7</c> Vendedor (PDV 15; F3-B28): define ou troca o vendedor da venda em andamento (sem permissão especial; nulo
    /// tira). Não muda valores: a comissão é da nuvem. Depois de finalizada, só no ERP (Fase 5).
    /// </summary>
    public void DefinirVendedor(Guid? vendedorId) => Atomico(() =>
    {
        if (!Aberta)
        {
            throw new RegraNegocioException("Não há venda em andamento para escolher o vendedor.");
        }

        if (vendedorId == Guid.Empty)
        {
            throw new ArgumentOutOfRangeException(nameof(vendedorId), "Vendedor sem id.");
        }

        VendedorId = vendedorId;
    });

    /// <summary>
    /// Tira o CPF/CNPJ e o cliente da venda (F5 › Del). Os cascos emprestados (F3-B40; D209) voltam a cobrados, com aviso.
    /// </summary>
    public void RemoverCliente(DateTimeOffset? agora = null) => Atomico(() =>
    {
        if (!Aberta)
        {
            throw new RegraNegocioException("Não há venda em andamento.");
        }

        if (ClienteId is not null)
        {
            ExigirClienteSemPagamentoComPessoa();
            VoltarEmprestadosACobrados(agora ?? UltimaInclusaoEm);
        }

        CpfCnpjNota = null;
        NomeNota = null;
        ClienteId = null;
    });

    /// <summary>
    /// O pagamento ativo de forma que exige pessoa (16.2) é do cliente identificado: trocá-lo ou tirá-lo deixaria o
    /// devedor errado (ou nenhum) no <c>venda.finalizada</c>. Remova o pagamento antes.
    /// </summary>
    private void ExigirClienteSemPagamentoComPessoa()
    {
        if (PagamentosAtivos.FirstOrDefault(p => p.ExigePessoa) is { } pagamento)
        {
            throw new RegraNegocioException(
                $"O pagamento em {pagamento.DescricaoForma} é do cliente identificado: remova o pagamento (Del) antes de trocar ou tirar o cliente.");
        }
    }

    private static bool DocumentoValido(string d) =>
        (d.Length == 11 && d.All(char.IsAsciiDigit))
        || (d.Length == 14 && d[..12].All(c => char.IsAsciiDigit(c) || char.IsAsciiLetterUpper(c)) && d[12..].All(char.IsAsciiDigit));

    // ---------------------------------------------------------------- estoque

    /// <summary>
    /// <c>componentes_estoque</c> do item (SYNC 9.7; D17 do dono): o produto <c>produzido</c> baixa os insumos da ficha
    /// técnica do snapshot (a da primeira inclusão), já multiplicados pela quantidade do item e acrescidos da perda,
    /// em 3 casas; sem saldo próprio. Vazio para os demais itens, inclusive os do combo (cada componente já é item) e o
    /// produto <c>simples</c> com ficha (só informativa, de custo).
    /// </summary>
    public IReadOnlyList<ComponenteBaixa> ComponentesEstoque(ItemVenda item)
    {
        ArgumentNullException.ThrowIfNull(item);
        if (item.Kit is not null || !_produtos.TryGetValue(item.ProdutoId, out var registrado)
            || registrado.Produto.Tipo != TipoProduto.Produzido || registrado.Produto.FichaTecnica is not { Count: > 0 } ficha)
        {
            return [];
        }

        return ficha
            .Select(c => new ComponenteBaixa(
                c.ProdutoId, c.VariacaoId, Arredondamento.Arred3(item.Quantidade * c.Quantidade * (1m + (c.PerdaPct / 100m)))))
            .Where(c => c.Quantidade > 0m)
            .ToList();
    }

    /// <summary>
    /// <c>itens_venda_complementos[].componentes_estoque</c> do <c>venda.finalizada</c> v2 (SYNC 9.7; F3-B14, F3-B15): o
    /// complemento com <c>baixa_estoque</c> cujo vinculado é <c>produzido</c> baixa os insumos da ficha do vinculado, do
    /// snapshot do produto do item, já multiplicados (quantidade do item × a do complemento × <c>quantidade_baixa</c>) e
    /// com a perda, em 3 casas, como a ficha do item (D17). Vazio nos demais: o vinculado simples ou matéria-prima a
    /// nuvem baixa pelo cadastro dela, o livre não baixa, e a opção que o snapshot não tem (venda gravada antes dele)
    /// fica sem a lista (a nuvem entra com o custo de referência).
    /// </summary>
    public IReadOnlyList<ComponenteBaixa> ComponentesEstoque(ItemVenda item, ComplementoItem complemento)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(complemento);
        if (OpcaoDoComplemento(item, complemento) is not { BaixaEstoque: true, FichaVinculado: { Count: > 0 } ficha } opcao)
        {
            return [];
        }

        var vezes = item.Quantidade * complemento.Quantidade * opcao.QuantidadeBaixa;
        return ficha
            .Select(c => new ComponenteBaixa(c.ProdutoId, c.VariacaoId, Arredondamento.Arred3(vezes * c.Quantidade * (1m + (c.PerdaPct / 100m)))))
            .Where(c => c.Quantidade > 0m)
            .ToList();
    }

    /// <summary>A opção do cadastro (no snapshot do produto do item) de uma linha de complemento; nula se o snapshot não a tem.</summary>
    public OpcaoComplemento? OpcaoDoComplemento(ItemVenda item, ComplementoItem complemento)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(complemento);
        return complemento.ComplementoId is { } id && _produtos.TryGetValue(item.ProdutoId, out var registrado)
            ? registrado.Produto.GruposComplementos?.SelectMany(g => g.Opcoes).FirstOrDefault(o => o.Id == id)
            : null;
    }

    /// <summary>
    /// Quanto a venda tira do saldo de cada produto (SYNC 15.2, "quantidades da venda em andamento"): itens não
    /// cancelados na unidade base (o fardo já vem multiplicado), os insumos da ficha no lugar do produzido e, desde o
    /// F3-B15, o vinculado com baixa de cada complemento (ou os insumos da ficha dele).
    /// </summary>
    public IReadOnlyDictionary<Guid, decimal> BaixasEstimadas()
    {
        var baixas = new Dictionary<Guid, decimal>();
        void Somar(Guid produto, decimal quantidade) => baixas[produto] = baixas.GetValueOrDefault(produto) + quantidade;
        foreach (var item in ItensAtivos)
        {
            foreach (var complemento in item.Complementos)
            {
                var insumos = ComponentesEstoque(item, complemento);
                foreach (var c in insumos)
                {
                    Somar(c.ProdutoId, c.Quantidade);
                }

                if (insumos.Count == 0 && OpcaoDoComplemento(item, complemento) is { BaixaEstoque: true, VinculadoComSaldo: true, ProdutoId: { } vinculado } opcao)
                {
                    Somar(vinculado, Arredondamento.Arred3(item.Quantidade * complemento.Quantidade * opcao.QuantidadeBaixa));
                }
            }

            var componentes = ComponentesEstoque(item);
            if (componentes.Count > 0)
            {
                foreach (var c in componentes)
                {
                    Somar(c.ProdutoId, c.Quantidade);
                }

                continue;
            }

            Somar(item.ProdutoId, item.Quantidade);
        }

        return baixas;
    }

    // ---------------------------------------------------------------- promoções (PDV 11.4; F3-B36)

    /// <summary>Quando a vigência das promoções é medida no recálculo.</summary>
    private enum ModoPromocoes
    {
        /// <summary>Inclusão ou aumento de quantidade: as promoções e a hora de agora (<see cref="DefinirPromocoes"/>).</summary>
        Agora,

        /// <summary>
        /// As demais mudanças refazem a conta com a lista e a hora da última inclusão: a promoção que venceu com a venda
        /// montada não sobe o preço de quem já passou os itens (sincronizacao.md 16.2).
        /// </summary>
        UltimaInclusao,

        /// <summary>Pagamento, finalização, cancelamento e releitura do banco: vale o desconto já praticado.</summary>
        Manter,
    }

    private sealed record FormaDaVendaInteira(Guid FormaPagamentoId, DateTimeOffset Em);

    /// <summary>As promoções em vigor na venda; nulas na venda relida antes do <see cref="RetomarPromocoes"/>.</summary>
    private PromocoesDaVenda? _promocoes;

    /// <summary>As que a próxima inclusão usa.</summary>
    private PromocoesDaVenda? _promocoesDeAgora;

    /// <summary>A forma cuja promoção está nos itens (F3-Q9, D80); a remoção do pagamento ou a mudança dos itens a tira.</summary>
    private Guid? _formaPromocao;

    private bool ReavaliaPromocoes => _promocoes is not null;

    /// <summary>As promoções e a hora da última inclusão, para a mesma venda relida do banco (<see cref="RetomarPromocoes"/>).</summary>
    public PromocoesDaVenda? PromocoesEmVigor => _promocoes;

    /// <summary>Σ <c>desconto_promocao</c> dos itens.</summary>
    public decimal DescontoPromocoes => ItensAtivos.Sum(i => i.DescontoPromocao);

    /// <summary>
    /// As promoções da loja e a hora corrigida de agora: valem a partir da próxima inclusão ou aumento de quantidade. Só
    /// guarda; nenhum valor muda aqui.
    /// </summary>
    public void DefinirPromocoes(PromocoesDaVenda promocoes)
    {
        ArgumentNullException.ThrowIfNull(promocoes);
        _promocoesDeAgora = promocoes;
    }

    /// <summary>
    /// A venda relida do banco (a volta de uma queda, a suspensa recuperada, a operação recusada) segue com os descontos
    /// gravados; as próximas mudanças refazem a conta com estas promoções, na hora da última inclusão
    /// (<see cref="UltimaInclusaoEm"/> quando quem chama não a guardou).
    /// </summary>
    public void RetomarPromocoes(PromocoesDaVenda promocoes)
    {
        ArgumentNullException.ThrowIfNull(promocoes);
        _promocoes = promocoes;
        _promocoesDeAgora ??= promocoes;
        var forma = PagamentosAtivos.Select(p => p.FormaPagamentoId).Distinct().ToList();
        var regras = promocoes.Lista.ToDictionary(p => p.Id, p => p.Regra);
        // A promoção que saiu do cadastro conta como a da forma: remover o pagamento refaz a conta sem ela.
        _formaPromocao = forma.Count == 1
                         && ItensAtivos.Any(i => i.PromocaoId is { } id
                                                 && (!regras.TryGetValue(id, out var regra) || regra is RegraPromocao.FormaPagamento))
            ? forma[0]
            : null;
    }

    /// <summary>
    /// A hora da última linha incluída (a venda sem itens, a do início), para a venda que volta de uma queda ou da suspensão.
    /// A linha do casco não conta: cobrar os cascos não é inclusão. O aumento da quantidade não muda o <see cref="ItemVenda.IncluidoEm"/>
    /// da linha, então a hora pode ficar antes da que valia (README, decisão 127).
    /// </summary>
    public DateTimeOffset UltimaInclusaoEm =>
        _itens.Where(i => !i.EhCasco).Select(i => i.IncluidoEm).DefaultIfEmpty(IniciadaEm).Max();

    /// <summary>
    /// O que a promoção da forma de pagamento daria se ela pagasse a venda inteira (F3-Q9, D80), sem mudar nada: o caixa
    /// oferece "pagar tudo no PIX com 5%". Nulo quando não há o que oferecer: nenhuma promoção vigente da forma, outra forma
    /// (ou parcelas) já lançada, a venda com mais bebida alcoólica do que o VA/VR pode pagar (MD 3.10.1), ou o total não cai
    /// abaixo do de agora ou já foi pago.
    /// </summary>
    public OfertaFormaPagamento? PreverPromocaoDaForma(FormaPagamentoInfo forma, DateTimeOffset agora)
    {
        ArgumentNullException.ThrowIfNull(forma);
        if (Status != StatusVenda.EmPagamento || _promocoes is null || forma.Fluxo is FluxoPagamento.Indisponivel or FluxoPagamento.BaixaInterna
            || !SoAVista(forma.Id) || !_promocoes.Lista.Any(p => DaForma(p, forma.Id) && p.ValeEm(agora, _fuso, LojaId)))
        {
            return null;
        }

        var foto = Fotografar();
        try
        {
            _ = VoltarDoPrecoParcelado();
            var antes = Total;
            Recalcular(forma: new FormaDaVendaInteira(forma.Id, agora));
            if (Total >= antes || Total <= Pago)
            {
                return null;
            }

            // Antes da maquininha: aceita, a oferta cobraria a venda inteira, e o lançamento recusaria o cartão já aprovado.
            if (forma.RestringeIdadeMinima && Total - Pago > MaximoFormasRestritas())
            {
                return null;
            }

            var aplicadas = _promocoes.Lista
                .Where(p => DaForma(p, forma.Id) && ItensAtivos.Any(i => i.PromocaoId == p.Id))
                .Select(p => ((RegraPromocao.FormaPagamento)p.Regra).Percentual)
                .Distinct()
                .ToList();
            return new OfertaFormaPagamento(
                forma.Id, forma.Descricao, aplicadas.Count == 1 ? aplicadas[0] : null, agora, antes, Total, Total - Pago);
        }
        finally
        {
            Reverter(foto);
        }
    }

    private bool SoAVista(Guid formaPagamentoId) =>
        PagamentosAtivos.All(p => p.FormaPagamentoId == formaPagamentoId && p.Parcelas <= 1);

    private static bool DaForma(Promocao promocao, Guid formaPagamentoId) =>
        promocao.Regra is RegraPromocao.FormaPagamento f && f.FormaPagamentoId == formaPagamentoId;

    /// <summary>
    /// Entra com a promoção da oferta aceita, antes de lançar o pagamento que quita a venda. O total tem de ser o que o
    /// operador viu: a maquininha ou o PIX já cobraram aquele valor.
    /// </summary>
    private void AplicarOferta(OfertaFormaPagamento oferta, FormaPagamentoInfo forma, int parcelas)
    {
        ExigirStatus(StatusVenda.EmPagamento, "lançar pagamento");
        if (oferta.FormaPagamentoId != forma.Id || parcelas > 1 || !SoAVista(forma.Id))
        {
            throw new RegraNegocioException($"O desconto de {forma.Descricao} vale só com a venda inteira paga nela, à vista.");
        }

        _ = VoltarDoPrecoParcelado();
        Recalcular(forma: new FormaDaVendaInteira(forma.Id, oferta.Em));
        if (Total != oferta.TotalDepois)
        {
            throw new RegraNegocioException("O total da venda mudou: escolha a forma de pagamento de novo.");
        }
    }

    /// <summary>
    /// <c>desconto_promocao</c> e <c>promocao_id</c> de cada item pelo <see cref="MotorPromocao"/>. Não é desconto do operador:
    /// fica fora do limite dele (12.3).
    /// </summary>
    private void AplicarPromocoes(FormaDaVendaInteira? forma)
    {
        _formaPromocao = null;
        if (_promocoes is not { Lista.Count: > 0 } promocoes)
        {
            return;
        }

        var vigentes = promocoes.Lista
            .Where(p => p.Regra is RegraPromocao.FormaPagamento
                ? forma is not null && DaForma(p, forma.FormaPagamentoId) && p.ValeEm(forma.Em, _fuso, LojaId)
                : p.ValeEm(promocoes.Em, _fuso, LojaId))
            .ToList();
        if (vigentes.Count == 0)
        {
            return;
        }

        var linhas = new List<LinhaPromocao>();
        foreach (var item in ItensAtivos)
        {
            if (_produtos.TryGetValue(item.ProdutoId, out var registrado)
                && LinhaPromocao.De(item, registrado.Produto.Tipo, new HashSet<Guid>(registrado.Produto.Categorias ?? [])) is { } linha)
            {
                linhas.Add(linha);
            }
        }

        var resultado = MotorPromocao.AvaliarVigentes(linhas, vigentes);
        foreach (var item in ItensAtivos)
        {
            if (resultado.Linhas.TryGetValue(item.Sequencia, out var desconto))
            {
                item.DescontoPromocao = desconto.Valor;
                item.PromocaoId = desconto.PromocaoId;
            }
        }

        if (forma is not null && resultado.Aplicadas.Any(a => a.Promocao.Regra is RegraPromocao.FormaPagamento))
        {
            _formaPromocao = forma.FormaPagamentoId;
        }
    }

    // ---------------------------------------------------------------- cálculo

    /// <summary>
    /// Desconto no total que conta no limite do operador: só a parte dele; o crédito dos cascos (origem <c>cliente</c>,
    /// C11c) não conta (PDV 12.3).
    /// </summary>
    private decimal DescontoTotalDoOperador => _descontoTotalOperador;

    /// <summary>Itens com base positiva; item de base zero (venda antiga gravada antes da validação) fica fora do rateio.</summary>
    private static List<BaseRateio> BasesRateio(IEnumerable<ItemVenda> ativos) =>
        ativos.Where(i => i.BaseRateio > 0m).Select(i => new BaseRateio(i.Sequencia, i.BaseRateio)).ToList();

    /// <param name="ajustarDescontoTotalAoTeto">
    /// Inclusão ou aumento de quantidade (decisão 27): o desconto no total em R$ é reduzido ao teto aceito se o preço das
    /// linhas cair (atacado, mix). Ao diminuir/cancelar, o % que sobe é recusado (decisão 11), não ajustado.
    /// </param>
    /// <param name="limiteConferidoDepois">
    /// Diminuir ou cancelar: quem chama recusa a operação que passa do limite (<see cref="ExigirLimiteMantido"/>), então o
    /// desconto no total em % não é ajustado aqui. Nos demais recálculos ele nunca passa do teto (decisão 127).
    /// </param>
    /// <param name="promocoes">O instante das promoções (<see cref="ModoPromocoes"/>).</param>
    /// <param name="forma">A forma que paga a venda inteira e o instante dela; só no <see cref="ModoPromocoes.UltimaInclusao"/>.</param>
    private void Recalcular(
        bool ajustarDescontoTotalAoTeto = false,
        ModoPromocoes promocoes = ModoPromocoes.UltimaInclusao,
        FormaDaVendaInteira? forma = null,
        bool limiteConferidoDepois = false)
    {
        if (promocoes == ModoPromocoes.Agora)
        {
            _promocoes = _promocoesDeAgora ?? _promocoes;
        }

        var reavaliar = promocoes != ModoPromocoes.Manter && ReavaliaPromocoes;
        if (reavaliar)
        {
            // Antes dos preços: o desconto do operador é medido sobre o valor da linha, não sobre o que a promoção deixou.
            foreach (var item in _itens.Where(i => !i.Cancelado && _produtos.ContainsKey(i.ProdutoId)))
            {
                item.DescontoPromocao = 0m;
                item.PromocaoId = null;
            }
        }

        Reprecificar();
        if (reavaliar)
        {
            AplicarPromocoes(forma);
        }

        AtualizarDescontosItemOrcamento();
        var ativos = ItensAtivos.ToList();
        QtdItens = ativos.Count;
        SubtotalBruto = ativos.Sum(i => i.ValorBruto);
        DescontoItens = ativos.Sum(i => i.DescontoItem + i.DescontoPromocao);
        var bases = BasesRateio(ativos);

        if (bases.Count == 0)
        {
            if (_descontoTotalOperador > 0m || AcrescimoTotal > 0m)
            {
                _avisos.Add("Desconto/acréscimo no total removido: a venda ficou sem itens.");
            }

            if (_cascosDescontados.Count > 0)
            {
                _avisos.Add(MensagemCascosDescontadosRemovidos(DescontoCascos, "a venda ficou sem itens"));
            }

            _descontoTotalOperador = 0m;
            DescontoTotalPct = null;
            _cascosDescontados.Clear();
            DescontoOrcamento = 0m;
            AcrescimoTotal = 0m;
        }
        else
        {
            if (DescontoTotalPct is { } pct)
            {
                _descontoTotalOperador = Arredondamento.ValorDoPercentual(bases.Sum(b => b.Base), pct);
                if (!limiteConferidoDepois)
                {
                    AjustarPercentualAoTeto(ativos, pct);
                }
            }
            else if (ajustarDescontoTotalAoTeto && _descontoTotalOperador > 0m && _tetoDescontoTotalPct is { } teto)
            {
                // Desconto no total em R$ (decisão 27): o recálculo do preço não pode levar o % da venda além do teto aceito.
                var outros = ativos.Sum(i => i.DescontoNoLimite + i.ReducaoPrecoManual);
                var permitido = Math.Max(0m, Arredondamento.Truncar2((ativos.Sum(i => i.ValorTabela) * teto / 100m) - outros));
                if (_descontoTotalOperador > permitido)
                {
                    _descontoTotalOperador = permitido;
                    _avisos.Add(permitido > 0m
                        ? $"Desconto no total ajustado para R$ {NumeroBr.Dinheiro(permitido)}: o preço dos itens mudou e o desconto passaria do seu limite."
                        : "Desconto no total removido: o preço dos itens mudou e o desconto passaria do seu limite.");
                }
            }

            // C11c: o crédito dos cascos é do cliente e vem primeiro; o do operador cabe no que sobra até o máximo.
            var maximo = Rateio.DescontoMaximo(bases);
            if (DescontoCascos > maximo)
            {
                _avisos.Add(MensagemCascosDescontadosRemovidos(DescontoCascos, "ficou maior que o total da venda"));
                _cascosDescontados.Clear();
            }

            // F3-B63 (D258): a parcela do orçamento entra depois da dos cascos e nunca recusa: o que não couber fica de fora.
            DescontoOrcamento = Math.Min(DescontoOrcamentoPedido(ativos), Math.Max(0m, maximo - DescontoCascos));
            if (_descontoTotalOperador > maximo - DescontoCascos - DescontoOrcamento)
            {
                _avisos.Add($"Desconto no total de R$ {NumeroBr.Dinheiro(_descontoTotalOperador)} removido: ficou maior que o subtotal.");
                _descontoTotalOperador = 0m;
                DescontoTotalPct = null;
            }

            if (_descontoTotalOperador == 0m)
            {
                _tetoDescontoTotalPct = null;
            }
        }

        DescontoTotal = _descontoTotalOperador + DescontoCascos + DescontoOrcamento;
        DescontoTotalOrigem = _descontoTotalOperador > 0m ? OrigemDescontoOperador
            : DescontoOrcamento > 0m ? OrigemDescontoOrcamento
            : DescontoTotal > 0m ? OrigemDescontoCliente
            : null;

        var descontos = Rateio.Distribuir(bases, DescontoTotal, TipoRateio.Desconto);
        var acrescimos = Rateio.Distribuir(bases, AcrescimoTotal, TipoRateio.Acrescimo);
        foreach (var item in _itens)
        {
            item.DescontoRateado = item.Cancelado ? 0m : descontos.GetValueOrDefault(item.Sequencia);
            item.AcrescimoRateado = item.Cancelado ? 0m : acrescimos.GetValueOrDefault(item.Sequencia);
            item.FreteRateado = 0m;
            item.ValorLiquido = item.ValorBruto - item.DescontoItem - item.DescontoPromocao - item.DescontoRateado
                                + item.AcrescimoRateado + item.FreteRateado;
        }

        Total = SubtotalBruto - DescontoItens - DescontoTotal + AcrescimoTotal + TaxaServico + TaxaEntrega + ValorFrete;
        Troco = PagamentosAtivos.Sum(p => p.Troco);
    }

    /// <summary>
    /// O desconto no total em % é aceito sobre a base que a promoção deixou, mas medido sobre a tabela: quando a base cresce
    /// (item sem promoção, promoção vencida, preço digitado, a promoção da forma que sai), o mesmo % pode passar do teto
    /// aceito. Aí o desconto fica no que cabe e vira valor em R$: o % não descreve mais o desconto, e a venda relida do
    /// banco não o refaz.
    /// </summary>
    private void AjustarPercentualAoTeto(List<ItemVenda> ativos, decimal pct)
    {
        var medida = MedidaDoPercentual(ativos);
        if (_descontoTotalOperador <= 0m || _tetoDescontoTotalPct is not { } teto || medida.CabeEm(teto))
        {
            return;
        }

        var outros = medida.Desconto - _descontoTotalOperador;
        _descontoTotalOperador = Math.Max(0m, Arredondamento.Truncar2((medida.Base * teto / 100m) - outros));
        DescontoTotalPct = null;
        _avisos.Add(_descontoTotalOperador > 0m
            ? $"Desconto no total de {NumeroBr.Percentual(pct)}% ajustado para R$ {NumeroBr.Dinheiro(_descontoTotalOperador)}: os itens mudaram e o desconto passaria do seu limite."
            : $"Desconto no total de {NumeroBr.Percentual(pct)}% removido: os itens mudaram e o desconto passaria do seu limite.");
    }

    /// <summary>
    /// A medida da venda para o teto do desconto no total em %. O preço digitado acima da tabela conta pelo digitado: subir
    /// o preço não é desconto (10.5) e não pode, sozinho, tirar o % aceito.
    /// </summary>
    private MedidaDesconto MedidaDoPercentual(List<ItemVenda> ativos) =>
        MedidaVenda() with { Base = ativos.Sum(i => Math.Max(i.ValorTabela, i.ValorBruto)) };

    /// <summary>
    /// Os cascos descontados saíram da venda (C11c): o cliente fica com os vazios, que só voltam como desconto (F11 › V)
    /// ou como entrada sem desconto.
    /// </summary>
    private static string MensagemCascosDescontadosRemovidos(decimal valor, string motivo) =>
        $"Desconto dos cascos de R$ {NumeroBr.Dinheiro(valor)} removido: {motivo}. Registre os vazios de novo pelo F11 › Vasilhames.";

    /// <summary>
    /// Desconto (R$) sobre o valor de tabela (R$) para o limite (PDV 12.3). <paramref name="Arredondamentos"/> = quantos
    /// descontos podem ter vindo de um % convertido com arred2: cada um pode ter subido até meio centavo, folga aceita
    /// para que "limite 10% aplica 10% sem senha" (12.5) valha também em valores pequenos.
    /// </summary>
    private readonly record struct MedidaDesconto(decimal Desconto, decimal Base, int Arredondamentos)
    {
        public decimal Percentual => Base <= 0m ? 0m : Desconto / Base * 100m;

        /// <summary>O maior % que pode ter dado este desconto antes do arredondamento.</summary>
        public decimal PercentualComFolga => Base <= 0m ? 0m : (Desconto + (Arredondamento.Centavo / 2m * Arredondamentos)) / Base * 100m;

        public bool CabeEm(decimal limitePct) =>
            Desconto <= 0m || Desconto <= (Base * limitePct / 100m) + (Arredondamento.Centavo / 2m * Arredondamentos);
    }

    private readonly record struct MedidasLimite(MedidaDesconto Venda, MedidaDesconto? Item);

    private MedidaDesconto MedidaVenda()
    {
        var ativos = ItensAtivos.ToList();
        return new MedidaDesconto(
            ativos.Sum(i => i.DescontoNoLimite + i.ReducaoPrecoManual) + DescontoTotalDoOperador,
            ativos.Sum(i => i.ValorTabela),
            ativos.Count(i => i.DescontoNoLimite > 0m) + (DescontoTotalDoOperador > 0m ? 1 : 0));
    }

    private static MedidaDesconto MedidaItem(ItemVenda item) =>
        new(item.DescontoNoLimite + item.ReducaoPrecoManual, item.ValorTabela, item.DescontoNoLimite > 0m ? 1 : 0);

    private MedidasLimite MedirLimite(ItemVenda? item) => new(MedidaVenda(), item is null ? null : MedidaItem(item));

    /// <summary>
    /// Depois de diminuir quantidade ou cancelar item, o desconto em R$ que ficou não pode passar do limite do operador
    /// nem do % já aceito antes (liberado por supervisor); senão a operação é desfeita.
    /// </summary>
    private void ExigirLimiteMantido(MedidasLimite antes, ItemVenda? item, decimal limiteOperadorPct, string acao)
    {
        if (item is { Cancelado: false } && antes.Item is { } itemAntes)
        {
            var depois = MedidaItem(item);
            if (!depois.CabeEm(Math.Max(limiteOperadorPct, itemAntes.Percentual)))
            {
                throw new RegraNegocioException(
                    $"Não é possível {acao}: o desconto do item {item.Sequencia} passaria a {NumeroBr.Percentual(depois.Percentual)}% " +
                    $"e excede seu limite ({NumeroBr.Percentual(limiteOperadorPct)}%). Remova o desconto do item antes.");
            }
        }

        var venda = MedidaVenda();
        if (!venda.CabeEm(Math.Max(limiteOperadorPct, antes.Venda.Percentual)))
        {
            throw new RegraNegocioException(
                $"Não é possível {acao}: o desconto da venda passaria a {NumeroBr.Percentual(venda.Percentual)}% " +
                $"e excede seu limite ({NumeroBr.Percentual(limiteOperadorPct)}%). Remova o desconto antes.");
        }
    }

    /// <summary>
    /// Dentro do limite do operador a liberação informada não é usada (<c>PorLiberacao</c> falso): o diálogo do supervisor
    /// pode montá-la antes de saber se precisa, e reaplicar um desconto menor com a mesma liberação não registra uma
    /// liberação que não aconteceu. O motivo só é exigido quando ela é usada (vai em <c>liberacoes[].motivo</c>, 1 a 255).
    /// </summary>
    private static ResultadoDesconto AvaliarLimite(IReadOnlyList<MedidaDesconto> medidas, decimal valor, decimal limiteOperadorPct, Liberacao? liberacao)
    {
        var pedido = medidas.Max(m => m.Percentual);
        if (medidas.All(m => m.CabeEm(limiteOperadorPct)))
        {
            return new ResultadoDesconto(SituacaoDesconto.Aplicado, pedido, valor);
        }

        if (liberacao is null)
        {
            return new ResultadoDesconto(SituacaoDesconto.ExigeLiberacao, pedido, valor);
        }

        if (string.IsNullOrWhiteSpace(liberacao.Motivo) || liberacao.Motivo.Trim().Length > MotivoLiberacaoMaximo)
        {
            throw new RegraNegocioException($"Informe o motivo da liberação (até {MotivoLiberacaoMaximo} caracteres).");
        }

        return medidas.All(m => m.CabeEm(liberacao.LimiteEfetivoPct))
            ? new ResultadoDesconto(SituacaoDesconto.Aplicado, pedido, valor, PorLiberacao: true)
            : new ResultadoDesconto(SituacaoDesconto.LiberacaoInsuficiente, pedido, valor);
    }

    /// <summary>
    /// Guarda a liberação usada (vai em <c>liberacoes</c> do payload e conta no <c>qtd_liberacoes</c> do fechamento). Fica
    /// mesmo que o desconto seja removido depois: o supervisor liberou, e a auditoria também registra. Só é chamada com
    /// <c>ResultadoDesconto.PorLiberacao</c> (motivo já validado) e como último passo dentro do <c>Atomico</c>, depois do
    /// <c>Recalcular</c>: uma falha da operação nunca deixa a linha para trás (o <c>Reverter</c> a desfaz de qualquer modo).
    /// </summary>
    private void RegistrarLiberacao(Liberacao liberacao, string acao, Guid? itemVendaId, decimal? percentual) =>
        _liberacoes.Add(new LiberacaoVenda(
            IdGerador.Novo(), acao, itemVendaId, percentual is { } pct ? Arredondamento.Arred(pct, Arredondamento.CasasPercentual) : null, liberacao.SupervisorId,
            liberacao.Motivo.Trim(), liberacao.ConcedidaEm));

    /// <summary>arred2(quantidade × preço); um item precisa valer ao menos R$ 0,01 (sem isso não há base de rateio).</summary>
    private static decimal ValorBrutoValido(decimal quantidade, decimal preco)
    {
        var bruto = Arredondamento.Arred2(quantidade * preco);
        if (bruto < Arredondamento.Centavo)
        {
            throw new RegraNegocioException(
                $"Quantidade × preço resulta em R$ 0,00 ({NumeroBr.Quantidade(quantidade)} × {NumeroBr.Preco(preco)}). Aumente a quantidade.");
        }

        if (bruto > ValorBrutoMaximo)
        {
            throw new RegraNegocioException(
                $"Quantidade × preço passa do valor máximo de uma linha ({NumeroBr.Quantidade(quantidade)} × {NumeroBr.Preco(preco)}). Confira o valor.");
        }

        return bruto;
    }

    /// <summary>Executa a operação inteira ou nada: qualquer exceção devolve a venda ao estado anterior.</summary>
    private T Atomico<T>(Func<T> operacao)
    {
        var foto = Fotografar();
        try
        {
            return operacao();
        }
        catch
        {
            Reverter(foto);
            throw;
        }
    }

    private void Atomico(Action operacao) => Atomico(() =>
    {
        operacao();
        return true;
    });

    private Foto Fotografar() => new(
        new Dictionary<Guid, ProdutoRegistrado>(_produtos),
        _itens.Count,
        _itens.Select(i => i.Capturar()).ToList(),
        _pagamentos.Count,
        _pagamentos.Select(p => p.Status).ToList(),
        _avisos.Count,
        _liberacoes.Count,
        _cobrancasPix.Count,
        _cobrancasPix.Select(c => c.Status).ToList(),
        [.. _cascosDescontados],
        [.. _cascosEmprestados],
        new FotoCabecalho(
            Status, StatusFiscal, DiaOperacional, DescontoTotal, DescontoTotalPct, DescontoTotalOrigem, AcrescimoTotal,
            FinalizadaEm, CanceladaEm, CanceladaPorId, CancelamentoAutorizadoPorId, MotivoCancelamento, CancelamentoOrigem,
            EventoFinalizacaoId, _tetoDescontoTotalPct, ClienteId, CpfCnpjNota, NomeNota, _descontoTotalOperador, TipoPreco,
            TipoPrecoAntesParcelado, _promocoes, _formaPromocao, Observacao, Orcamento, DescontoOrcamento));

    private void Reverter(Foto foto)
    {
        _produtos.Clear();
        foreach (var (id, registrado) in foto.Produtos)
        {
            _produtos[id] = registrado;
        }

        _itens.RemoveRange(foto.QtdItens, _itens.Count - foto.QtdItens);
        for (var i = 0; i < foto.QtdItens; i++)
        {
            _itens[i].Restaurar(foto.Itens[i]);
        }

        _pagamentos.RemoveRange(foto.QtdPagamentos, _pagamentos.Count - foto.QtdPagamentos);
        for (var i = 0; i < foto.QtdPagamentos; i++)
        {
            _pagamentos[i].Status = foto.StatusPagamentos[i];
        }

        _avisos.RemoveRange(foto.QtdAvisos, _avisos.Count - foto.QtdAvisos);
        _liberacoes.RemoveRange(foto.QtdLiberacoes, _liberacoes.Count - foto.QtdLiberacoes);
        _cobrancasPix.RemoveRange(foto.QtdCobrancas, _cobrancasPix.Count - foto.QtdCobrancas);
        for (var i = 0; i < foto.QtdCobrancas; i++)
        {
            _cobrancasPix[i].Status = foto.StatusCobrancas[i];
        }

        _cascosDescontados.Clear();
        _cascosDescontados.AddRange(foto.CascosDescontados);
        _cascosEmprestados.Clear();
        _cascosEmprestados.AddRange(foto.CascosEmprestados);

        var c = foto.Cabecalho;
        Status = c.Status;
        StatusFiscal = c.StatusFiscal;
        DiaOperacional = c.DiaOperacional;
        DescontoTotal = c.DescontoTotal;
        DescontoTotalPct = c.DescontoTotalPct;
        DescontoTotalOrigem = c.DescontoTotalOrigem;
        AcrescimoTotal = c.AcrescimoTotal;
        FinalizadaEm = c.FinalizadaEm;
        CanceladaEm = c.CanceladaEm;
        CanceladaPorId = c.CanceladaPorId;
        CancelamentoAutorizadoPorId = c.CancelamentoAutorizadoPorId;
        MotivoCancelamento = c.MotivoCancelamento;
        CancelamentoOrigem = c.CancelamentoOrigem;
        EventoFinalizacaoId = c.EventoFinalizacaoId;
        _tetoDescontoTotalPct = c.TetoDescontoTotalPct;
        _descontoTotalOperador = c.DescontoTotalOperador;
        ClienteId = c.ClienteId;
        CpfCnpjNota = c.CpfCnpjNota;
        NomeNota = c.NomeNota;
        TipoPreco = c.TipoPreco;
        TipoPrecoAntesParcelado = c.TipoPrecoAntesParcelado;
        _promocoes = c.Promocoes;
        _formaPromocao = c.FormaPromocao;
        Observacao = c.Observacao;
        Orcamento = c.Orcamento;
        DescontoOrcamento = c.DescontoOrcamento;
        RecalcularTotaisSemRateio();
    }

    /// <summary>Os rateios dos itens já voltaram da foto; aqui só os totais do cabeçalho, que derivam deles.</summary>
    private void RecalcularTotaisSemRateio()
    {
        var ativos = ItensAtivos.ToList();
        QtdItens = ativos.Count;
        SubtotalBruto = ativos.Sum(i => i.ValorBruto);
        DescontoItens = ativos.Sum(i => i.DescontoItem + i.DescontoPromocao);
        Total = SubtotalBruto - DescontoItens - DescontoTotal + AcrescimoTotal + TaxaServico + TaxaEntrega + ValorFrete;
        Troco = PagamentosAtivos.Sum(p => p.Troco);
    }

    private sealed record Foto(
        Dictionary<Guid, ProdutoRegistrado> Produtos,
        int QtdItens,
        List<ItemVenda.EstadoItem> Itens,
        int QtdPagamentos,
        List<string> StatusPagamentos,
        int QtdAvisos,
        int QtdLiberacoes,
        int QtdCobrancas,
        List<string> StatusCobrancas,
        List<CascoDescontado> CascosDescontados,
        List<CascoEmprestado> CascosEmprestados,
        FotoCabecalho Cabecalho);

    private sealed record FotoCabecalho(
        string Status,
        string StatusFiscal,
        DateOnly? DiaOperacional,
        decimal DescontoTotal,
        decimal? DescontoTotalPct,
        string? DescontoTotalOrigem,
        decimal AcrescimoTotal,
        DateTimeOffset? FinalizadaEm,
        DateTimeOffset? CanceladaEm,
        Guid? CanceladaPorId,
        Guid? CancelamentoAutorizadoPorId,
        string? MotivoCancelamento,
        string? CancelamentoOrigem,
        Guid? EventoFinalizacaoId,
        decimal? TetoDescontoTotalPct,
        Guid? ClienteId,
        string? CpfCnpjNota,
        string? NomeNota,
        decimal DescontoTotalOperador,
        string TipoPreco,
        string? TipoPrecoAntesParcelado,
        PromocoesDaVenda? Promocoes,
        Guid? FormaPromocao,
        string? Observacao,
        VinculoOrcamento? Orcamento,
        decimal DescontoOrcamento);

    private static void ValidarQuantidade(decimal quantidade, bool fracionavel)
    {
        if (MotivoQuantidadeInvalida(quantidade, fracionavel) is { } motivo)
        {
            throw new RegraNegocioException(motivo);
        }
    }

    private static string? MotivoQuantidadeInvalida(decimal quantidade, bool fracionavel)
    {
        if (quantidade <= 0m || quantidade > QuantidadeMaxima)
        {
            return "Quantidade deve ser maior que zero e no máximo 9.999,999.";
        }

        if (!Arredondamento.CabeEm(quantidade, Arredondamento.CasasQuantidade))
        {
            return "Quantidade com no máximo 3 casas decimais.";
        }

        return !fracionavel && decimal.Truncate(quantidade) != quantidade
            ? "Produto vendido por unidade, informe quantidade inteira."
            : null;
    }

    private ItemVenda ObterItemAtivo(int sequencia)
    {
        var item = ObterItem(sequencia);
        if (item.Cancelado)
        {
            throw new RegraNegocioException($"O item {sequencia} já está cancelado.");
        }

        return item;
    }

    private void ExigirStatus(string status, string acao)
    {
        if (Status != status)
        {
            var mensagem = Status switch
            {
                StatusVenda.EmPagamento => $"Não é possível {acao} durante o pagamento. Pressione Esc para voltar aos itens.",
                StatusVenda.Finalizada => $"Venda finalizada: não é possível {acao}.",
                StatusVenda.Cancelada => $"Venda cancelada: não é possível {acao}.",
                _ => $"Não é possível {acao} agora.",
            };
            throw new RegraNegocioException(mensagem);
        }
    }

    private void ExigirSemPagamentos(string acao)
    {
        if (PagamentosAtivos.Any())
        {
            throw new RegraNegocioException($"Há pagamentos lançados: remova-os na tela de pagamento antes de {acao}.");
        }
    }
}
