using System.Globalization;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Pessoas;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Eventos;
using GenesisPDV.Sync.Protocolo;
using GenesisPDV.Sync.Push;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Servicos;

/// <summary>A venda achada para a troca (local ou online), com o número que a tela mostra e o prazo já conferido.</summary>
/// <param name="ForaDoPrazo">Passou de <c>pdv.dias_validade_cupom_troca</c>: pede <c>pdv.troca.fora_prazo</c> (D224).</param>
/// <param name="Aviso">O que a tela mostra junto (a consulta à nuvem sem resposta, a devolução já feita); nulo sem aviso.</param>
public sealed record VendaParaTroca(VendaOrigemTroca Venda, string NumeroExibicao, bool ForaDoPrazo, bool Online, string? Aviso);

/// <summary>O produto da troca sem a venda de origem (D92): o teto é o preço de venda atual.</summary>
public sealed record ProdutoSemOrigem(Guid ProdutoId, Guid? VariacaoId, string Descricao, decimal PrecoAtual, bool SoValor);

/// <summary>O que o operador montou no Ctrl+T (a tela já aplicou as regras; o serviço confere de novo antes de gravar).</summary>
/// <param name="Venda">A venda de origem; nula na troca sem ela (só vale, D92).</param>
/// <param name="NomeCliente">O nome do cliente para o vale impresso (nulo sem cliente).</param>
public sealed record PedidoTroca(
    VendaParaTroca? Venda, IReadOnlyList<ItemTrocaEscolhido> Itens, string Resolucao, string Motivo, Guid? ClienteId, string? NomeCliente = null);

/// <summary>A troca gravada: o vale (o código, nunca os dígitos) e os avisos da impressora e da gaveta.</summary>
public sealed record ResultadoTroca(Guid TrocaId, string Resolucao, decimal Valor, string? CodigoVale, IReadOnlyList<string> Avisos);

/// <summary>
/// O crédito da troca imediata (PDV 23.2; F3-B47): o vale que acabou de ser emitido e ainda não saiu impresso. A venda
/// seguinte paga com ele sem pedir os dígitos (o caixa os tem), e ele sai impresso com o saldo que restar; se a venda
/// não for concluída, sai com o saldo livre (o que nenhuma venda aberta ou suspensa deste caixa lançou com ele). Os
/// dígitos ficam só na memória até a impressão.
/// </summary>
/// <param name="OperadorId">Quem fez a troca: só para ele o caixa manda os dígitos sozinho (outro operador lê o vale impresso).</param>
public sealed record CreditoTroca(
    Guid TrocaId, Guid ValeId, string Codigo, string? Digitos, decimal Valor, DateOnly Validade, string? Cliente, DateTimeOffset EmitidoEm,
    Guid OperadorId);

/// <summary>
/// Troca e devolução no caixa (Ctrl+T; PDV 19.3, 23; F3-B47; README do PDV › decisão 133). A ordem: localizar a venda (o
/// cupom <c>CT…</c> com o DV, o número, o CPF/CNPJ; aqui, depois na nuvem), perguntar à nuvem o estado da venda deste caixa
/// (D222, 3 s; sem resposta segue com o que sabe), escolher os itens (a regra do restante, o casco fora, o kit inteiro), a
/// resolução (troca imediata, vale ou dinheiro; sem a venda de origem, só vale) e gravar o <c>troca.registrada</c> com o
/// vale dentro. O vale-troca sai impresso na hora; o da troca imediata fica como <see cref="CreditoTrocaPendente"/> até a
/// venda seguinte. As permissões: <c>pdv.troca.realizar</c>; fora do prazo ou sem a venda, <c>pdv.troca.fora_prazo</c>
/// (Encarregado, D224); em dinheiro, <c>pdv.troca.devolver_dinheiro</c> (D91). Quem não tem, pede a liberação, e o
/// supervisor precisa de todas as que faltam ao operador.
/// </summary>
public sealed partial class ServicoVenda
{
    /// <summary>"CT…" lido no campo da venda: a troca é pelo Ctrl+T.</summary>
    public const string MensagemCupomTrocaNoCampo = "Cupom de troca: use Ctrl+T.";

    public const string MensagemTrocaIndisponivel = "A troca no caixa chega com a atualização da nuvem: por enquanto, faça a troca pelo ERP.";

    public const string MensagemTrocaComVendaAberta = "Finalize ou cancele a venda em andamento antes da troca.";

    public const string MensagemVendaTrocaNaoEncontrada = "Venda não encontrada neste caixa, e sem conexão com a nuvem para procurá-la nas outras lojas.";

    public const string LocalizacaoTroca = "PDV › Troca";

    /// <summary>Quantas vendas a busca pelo CPF/CNPJ devolve (a mesma lista de até 20 da nuvem).</summary>
    public const int LimiteVendasPorCliente = 20;

    public const string MensagemClienteTrocaSemCadastro =
        "Nenhum cliente cadastrado com este CPF/CNPJ: cadastre pelo F5 › Ins (Novo cliente) numa venda, ou pelo ERP › Pessoas.";

    /// <summary>A saída do app com o crédito da troca imediata ainda na memória: a tela mostra isto enquanto o vale sai (F3-B47).</summary>
    public const string MensagemCreditoAoSairImprimindo = "Imprimindo o vale da troca imediata antes de sair…";

    /// <summary>O vale do crédito impresso na saída do app, com o saldo livre (<paramref name="saldo"/>).</summary>
    public static string MensagemCreditoAoSair(decimal saldo) =>
        $"O vale da troca imediata ainda não tinha saído: foi impresso agora com o saldo livre (R$ {NumeroBr.Dinheiro(saldo)}) — entregue ao cliente e feche de novo para sair.";

    /// <summary>
    /// O crédito da troca imediata que ficou todo em vendas suspensas (ou abertas) deste caixa: nenhum vale sai, e o crédito
    /// só existe nelas (revisão D63 do PR-26).
    /// </summary>
    public const string MensagemCreditoTodoNaSuspensa =
        "O crédito da troca imediata está todo numa venda suspensa (ou em aberto) deste caixa: nenhum vale foi impresso. Recupere e conclua essa venda; se o cliente desistir, remova o pagamento em vale (Del), cancele o vale e emita outro com o saldo (F11 › C › 3) ou pelo ERP › Vales.";

    /// <summary>Parte do crédito da troca imediata numa venda suspensa: o vale saiu só com o saldo livre.</summary>
    public static string MensagemCreditoEmParteNaSuspensa(decimal livre, decimal retido) =>
        $"O vale da troca imediata saiu com o saldo livre (R$ {NumeroBr.Dinheiro(livre)}): R$ {NumeroBr.Dinheiro(retido)} estão numa venda suspensa (ou em aberto) deste caixa e só voltam ao vale com a remoção do pagamento (Del).";

    /// <summary>
    /// O pagamento removido (Del) com o crédito de uma troca cujo vale não saiu impresso: o valor voltou ao vale, mas o
    /// cliente não tem o papel nem os dígitos (revisão D63 do PR-26).
    /// </summary>
    public static string MensagemCreditoSemPapelRemovido(string codigo) =>
        $"O valor voltou ao vale {codigo}, mas esse vale da troca não saiu impresso (o cliente não tem o papel nem os dígitos): cancele o vale e emita outro com o saldo (F11 › C › 3) ou pelo ERP › Vales.";

    /// <summary>O vale da troca imediata que espera a venda seguinte (nulo sem crédito).</summary>
    public CreditoTroca? CreditoTrocaPendente { get; private set; }

    /// <summary>O Ctrl+T existe neste caixa: o <c>troca.registrada</c> v1 anunciado (<see cref="RecursoNuvem.TrocaR4"/>).</summary>
    public async Task<bool> TrocaDisponivelAsync(CancellationToken ct = default) =>
        await repositorioCaixa.RecursoDisponivelAsync(RecursoNuvem.TrocaR4.Tipo, RecursoNuvem.TrocaR4.Versao, ct);

    /// <summary>
    /// Localiza a venda da troca pelo que o operador leu ou digitou: o cupom <c>CT…</c> (com o DV), o número de exibição
    /// (<c>L01-C02-000123</c>), o número deste caixa ou o CPF/CNPJ do cliente (até 20: as vendas deste caixa e as da nuvem,
    /// juntas; sem a nuvem, só as daqui). Aqui primeiro; depois a nuvem. A venda deste caixa passa pela consulta do estado
    /// (D222); na lista pelo documento, só pela projeção (a consulta de 3 s por venda prenderia a tela).
    /// <para>
    /// Pelo CPF/CNPJ (o histórico de compras de uma pessoa, LGPD), a busca pede <c>pdv.troca.realizar</c> ou a liberação de
    /// quem a tem (revisão D63 do PR-26; README do PDV › decisão 133): a tela pede antes da busca e o serviço confere de
    /// novo. A busca liberada grava a auditoria <c>liberacao</c> com o documento mascarado; a consulta em si fica na
    /// auditoria <c>consulta_cliente</c> que a nuvem grava (a ação é só do servidor: o caixa não a grava).
    /// </para>
    /// </summary>
    public Task<IReadOnlyList<VendaParaTroca>> LocalizarVendasTrocaAsync(string lido, CancellationToken ct) =>
        LocalizarVendasTrocaAsync(lido, null, ct);

    /// <inheritdoc cref="LocalizarVendasTrocaAsync(string, CancellationToken)"/>
    /// <param name="liberacao">A liberação de quem tem <c>pdv.troca.realizar</c> (o operador sem ela); a tela a guarda para a
    /// gravação da troca da venda achada, só quando falta ao operador apenas essa permissão
    /// (<see cref="LiberacaoCobreTroca"/>).</param>
    public async Task<IReadOnlyList<VendaParaTroca>> LocalizarVendasTrocaAsync(string lido, LiberacaoConcedida? liberacao, CancellationToken ct = default)
    {
        var texto = (lido ?? string.Empty).Trim();
        if (texto.Length == 0)
        {
            throw new RegraNegocioException("Leia o cupom de troca (CT…) ou digite o número da venda ou o CPF/CNPJ do cliente.");
        }

        var (lojaCodigo, numeroCaixa) = (sessao.LojaCodigo, sessao.SessaoCaixa?.NumeroCaixa ?? 0);
        FiltroBuscaVendas filtro;
        long? numeroLocal = null;
        string? porDocumento = null;
        if (texto.StartsWith("CT", StringComparison.OrdinalIgnoreCase))
        {
            var cupom = CodigoVale.ConferirCupomTroca(texto);
            if (cupom is not { Valido: true, Codigo: { } codigo })
            {
                throw new RegraNegocioException(cupom.Motivo == MotivoCodigoInvalido.DigitoVerificador
                    ? "Cupom de troca com dígito errado: confira a leitura ou digite de novo."
                    : "Cupom de troca inválido: leia o código de barras do cupom (CT…).");
            }

            numeroLocal = cupom.Loja == lojaCodigo && cupom.Caixa == numeroCaixa ? cupom.Numero : null;
            filtro = FiltroBuscaVendas.PorCupom(codigo);
        }
        else if (NumeroExibicao(texto) is { } exibicao)
        {
            numeroLocal = exibicao.Loja == lojaCodigo && exibicao.Caixa == numeroCaixa ? exibicao.Numero : null;
            filtro = FiltroBuscaVendas.PorNumero(exibicao.Loja, exibicao.Caixa, exibicao.Numero);
        }
        else if (DocumentoPessoa.Valido(texto) is { } documento)
        {
            await ExigirPermissaoBuscaPorDocumentoAsync(documento, liberacao, ct);
            filtro = FiltroBuscaVendas.PorCliente(documento, Operador.Id);
            porDocumento = documento;
        }
        else if (long.TryParse(texto, NumberStyles.None, CultureInfo.InvariantCulture, out var numero) && numero > 0)
        {
            numeroLocal = numero;
            filtro = FiltroBuscaVendas.PorNumero(lojaCodigo, numeroCaixa, numero);
        }
        else
        {
            throw new RegraNegocioException("Não reconheci o cupom, o número da venda nem o CPF/CNPJ: confira o que foi digitado.");
        }

        var dias = await DiasDoCupomAsync(ct);
        if (numeroLocal is { } n && await repositorioCaixa.VendaPorNumeroAsync(n, ct) is { } vendaId
                                 && await repositorioCaixa.VendaParaTrocaAsync(vendaId, Fuso, ct) is { } local)
        {
            return [await VendaDoCaixaAsync(local, dias, ct)];
        }

        // Pelo documento: as vendas deste caixa (PDV 23.1: o local antes), que valem sem a nuvem.
        var locais = new List<VendaParaTroca>();
        if (porDocumento is { } doc)
        {
            foreach (var id in await repositorioCaixa.VendasPorDocumentoAsync(doc, LimiteVendasPorCliente, ct))
            {
                if (await repositorioCaixa.VendaParaTrocaAsync(id, Fuso, ct) is { } daqui)
                {
                    locais.Add(await VendaDoCaixaAsync(daqui, dias, ct, consultarNuvem: false));
                }
            }
        }

        var busca = consultasOnline is null ? ResultadoOnline<RespostaBuscaVendas>.SemResposta : await consultasOnline.BuscarVendasAsync(filtro, ct);
        if (busca.Resposta is not { } resposta)
        {
            if (locais.Count > 0)
            {
                const string semNuvem = "Sem resposta da nuvem: a troca segue com o que este caixa sabe da venda.";
                return [.. locais.Select(v => v with { Aviso = v.Aviso is null ? semNuvem : $"{v.Aviso} {semNuvem}" })];
            }

            if (busca.Recusa is { } recusa)
            {
                throw new RegraNegocioException(recusa.Status == System.Net.HttpStatusCode.NotFound ? "Venda não encontrada." : recusa.Message);
            }

            throw new RegraNegocioException(MensagemVendaTrocaNaoEncontrada);
        }

        var lista = new List<VendaParaTroca>();
        foreach (var v in resposta.Vendas)
        {
            lista.Add(await VendaDaNuvemAsync(v, dias, ct));
        }

        // As daqui que a nuvem ainda não tem (a venda na fila) entram também; as que ela tem vêm com o devolvido dela.
        lista.AddRange(locais.Where(l => lista.All(n => n.Venda.VendaId != l.Venda.VendaId)));
        if (lista.Count == 0)
        {
            throw new RegraNegocioException("Nenhuma venda encontrada para a troca.");
        }

        return [.. lista.Take(LimiteVendasPorCliente)];
    }

    /// <summary>A permissão que a busca da venda da troca pede ao supervisor antes de buscar, ou nula (o operador tem).</summary>
    public string? PermissaoParaBuscarTroca() => Operador.Tem(PermissoesPdv.TrocaRealizar) ? null : PermissoesPdv.TrocaRealizar;

    /// <summary>
    /// A busca pelo CPF/CNPJ (revisão D63 do PR-26): <c>pdv.troca.realizar</c> do operador, ou a liberação de quem a tem, que
    /// grava a auditoria <c>liberacao</c> com o documento mascarado (nunca o número inteiro).
    /// </summary>
    private async Task ExigirPermissaoBuscaPorDocumentoAsync(string documento, LiberacaoConcedida? liberacao, CancellationToken ct)
    {
        if (Operador.Tem(PermissoesPdv.TrocaRealizar))
        {
            return;
        }

        if (liberacao is null)
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemSemPermissao);
        }

        if (!liberacao.Supervisor.Tem(PermissoesPdv.TrocaRealizar))
        {
            throw new RegraNegocioException($"Liberação negada: {liberacao.Supervisor.Nome} não tem a permissão {PermissoesPdv.TrocaRealizar}.");
        }

        await terminal.RegistrarAuditoriaAsync("liberacao", Operador.Id, "trocas", null,
            $"Busca de vendas do cliente {DocumentoMascarado(documento)} para a troca, liberada por {liberacao.Supervisor.Nome}",
            LocalizacaoTroca, liberacao.Supervisor.Id, ct, liberacao.Motivo);
    }

    /// <summary>CPF <c>***.456.789-**</c> e CNPJ <c>**.345.678/0001-**</c> (o mesmo da Central › Vendas).</summary>
    private static string DocumentoMascarado(string documento) => ViewModels.Central.LinhaVendaCentralViewModel.MascararDocumento(documento);

    /// <summary>
    /// A liberação dada antes da busca (<paramref name="liberacao"/>) serve de novo na gravação só para a
    /// <c>pdv.troca.realizar</c> da venda achada por ela: o supervisor liberou "buscar a venda", sem ver o valor nem a
    /// resolução. Quando falta ao operador mais alguma (fora do prazo, sem a venda de origem, em dinheiro), a tela pede uma
    /// liberação nova com o valor da troca (revisão D63 do PR-26).
    /// </summary>
    public bool LiberacaoCobreTroca(VendaParaTroca? venda, string resolucao, LiberacaoConcedida? liberacao) =>
        liberacao is not null && venda is not null && liberacao.Supervisor.Tem(PermissoesPdv.TrocaRealizar)
        && PermissoesDaTroca(venda, resolucao).Where(p => !Operador.Tem(p)).SequenceEqual([PermissoesPdv.TrocaRealizar]);

    /// <summary>
    /// O cliente da troca (o vale nominal e <c>pdv.vale_exige_cliente_acima</c>): o CPF/CNPJ de um cliente cadastrado, ou o
    /// nome ou o código pela busca do F5 (PDV 14.2) quando ela acha um só ativo. O vale-troca é de uma pessoa cadastrada
    /// (<c>vales.pessoa_id</c>): o documento sem cadastro não basta.
    /// </summary>
    public async Task<ClienteLocal> ClienteDaTrocaAsync(string texto, CancellationToken ct = default)
    {
        var filtro = (texto ?? string.Empty).Trim();
        if (filtro.Length == 0)
        {
            throw new RegraNegocioException("Digite o CPF/CNPJ, o nome ou o código do cliente.");
        }

        ClienteLocal cliente;
        if (DocumentoPessoa.Valido(filtro) is { } documento)
        {
            cliente = await consultas.ClientePorDocumentoAsync(documento, ct) ?? throw new RegraNegocioException(MensagemClienteTrocaSemCadastro);
        }
        else
        {
            var achados = await consultas.BuscarClientesAsync(filtro, ct);
            var codigo = int.TryParse(filtro, NumberStyles.None, CultureInfo.InvariantCulture, out var n) ? n : (int?)null;
            var ativos = achados.Where(c => c.Ativa).ToList();
            cliente = achados.FirstOrDefault(c => codigo is not null && !c.CadastroLocal && c.Codigo == codigo)
                      ?? (ativos.Count == 1 ? ativos[0] : achados.Count == 1 ? achados[0] : null)
                      ?? throw new RegraNegocioException(achados.Count == 0
                          ? "Cliente não encontrado: confira o nome, o código ou o CPF/CNPJ."
                          : "Mais de um cliente encontrado: digite o CPF/CNPJ ou o código.");
        }

        return cliente.Ativa ? cliente : throw new RegraNegocioException(MensagemClienteInativo);
    }

    /// <summary>O cliente pelo id (o da venda de origem), para o nome no vale e na tela; nulo se o caixa não o conhece.</summary>
    public Task<ClienteLocal?> ClientePorIdAsync(Guid clienteId, CancellationToken ct = default) => consultas.ClienteAsync(clienteId, ct);

    /// <summary>
    /// O produto da troca sem a venda de origem (D92, D220; F3-Q21): pelo código, com o preço de venda atual como teto e o
    /// "só valor" do cadastro (D93).
    /// </summary>
    public async Task<ProdutoSemOrigem> ProdutoSemOrigemAsync(string codigo, CancellationToken ct = default)
    {
        var achados = await catalogo.ResolverAsync((codigo ?? string.Empty).Trim(), ct);
        if (achados.Count == 0)
        {
            throw new RegraNegocioException("Produto não encontrado.");
        }

        var r = achados[0];
        var p = r.Produto;
        var soValor = !p.ControlaEstoque || p.Tipo is TipoProduto.Kit or TipoProduto.Produzido or TipoProduto.Servico;
        return new ProdutoSemOrigem(p.Id, r.VariacaoId, p.Descricao, p.PrecoVenda, soValor);
    }

    /// <summary>
    /// As permissões que a troca pede (D91, D92, D224): <c>pdv.troca.realizar</c>; fora do prazo ou sem a venda de origem,
    /// <c>pdv.troca.fora_prazo</c>; em dinheiro, <c>pdv.troca.devolver_dinheiro</c>.
    /// </summary>
    public static IReadOnlyList<string> PermissoesDaTroca(VendaParaTroca? venda, string resolucao)
    {
        var lista = new List<string> { PermissoesPdv.TrocaRealizar };
        if (venda is null || venda.ForaDoPrazo)
        {
            lista.Add(PermissoesPdv.TrocaForaPrazo);
        }

        if (resolucao == ResolucaoTroca.Dinheiro)
        {
            lista.Add(PermissoesPdv.TrocaDevolverDinheiro);
        }

        return lista;
    }

    /// <summary>
    /// A primeira permissão da troca que o operador não tem (a tela pede a liberação por ela), ou nula. O supervisor da
    /// liberação precisa de todas as que faltam (a gravação confere).
    /// </summary>
    public string? PermissaoParaTrocar(VendaParaTroca? venda, string resolucao) =>
        PermissoesDaTroca(venda, resolucao).FirstOrDefault(p => !Operador.Tem(p));

    /// <summary>
    /// Grava a troca (o resumo da classe): confere de novo as regras (<see cref="RegrasTroca.Validar"/>), as permissões (o
    /// supervisor da liberação precisa de todas as que faltam ao operador), a gaveta (o dinheiro que sai) e grava o
    /// <c>troca.registrada</c>. O vale-troca sai impresso; o da troca imediata vira o <see cref="CreditoTrocaPendente"/>; o
    /// dinheiro abre a gaveta.
    /// </summary>
    public async Task<ResultadoTroca> RegistrarTrocaAsync(PedidoTroca pedido, LiberacaoConcedida? liberacao, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(pedido);
        if (VendaAberta)
        {
            throw new RegraNegocioException(MensagemTrocaComVendaAberta);
        }

        if (!await TrocaDisponivelAsync(ct))
        {
            throw new RegraNegocioException(MensagemTrocaIndisponivel);
        }

        var aberta = sessao.SessaoCaixa ?? throw new RegraNegocioException(RepositorioCaixa.MensagemSemSessao);
        var lojaId = sessao.Identidade?.LojaId ?? aberta.LojaId;
        var avisos = new List<string>();
        // Uma troca imediata anterior sem a venda seguinte: o vale dela sai agora com o saldo livre.
        if (await ImprimirCreditoPendenteAsync(null, ct) is { } avisoCredito)
        {
            avisos.Add(avisoCredito);
        }

        var faltam = PermissoesDaTroca(pedido.Venda, pedido.Resolucao).Where(p => !Operador.Tem(p)).ToList();
        if (faltam.Count > 0)
        {
            if (liberacao is null)
            {
                throw new RegraNegocioException(ServicoCaixa.MensagemSemPermissao);
            }

            if (faltam.FirstOrDefault(p => !liberacao.Supervisor.Tem(p)) is { } negada)
            {
                throw new RegraNegocioException($"Liberação negada: {liberacao.Supervisor.Nome} não tem a permissão {negada}.");
            }
        }

        var venda = pedido.Venda?.Venda;
        // O cliente informado na tela, ou o da venda de origem (o vale nominal e a exigência acima do limite).
        var clienteId = pedido.ClienteId ?? venda?.ClienteId;
        var kitParcial = await configuracoes.ObterBoolAsync(ChavesConfiguracao.TrocaKitParcial, lojaId, false, ct);
        var exigeCliente = await configuracoes.ObterDinheiroAsync(ChavesConfiguracao.ValeExigeClienteAcima, lojaId, 0m, ct);
        var precos = venda is null
            ? (await repositorioCaixa.ProdutosDaTrocaAsync(pedido.Itens.Select(i => i.ProdutoId).ToList(), ct)).ToDictionary(p => p.Key, p => p.Value.PrecoAtual)
            : null;
        var recusa = RegrasTroca.Validar(venda, pedido.Itens, pedido.Resolucao, pedido.Motivo, kitParcial, clienteId, exigeCliente, precos);
        if (recusa != RecusaTroca.Nenhuma)
        {
            throw new RegraNegocioException(RegrasTroca.Mensagem(recusa));
        }

        var valor = pedido.Itens.Sum(i => i.ValorTotal);
        if (pedido.Resolucao == ResolucaoTroca.Dinheiro && await repositorioCaixa.DinheiroGavetaAsync(aberta.Id, ct) is { } naGaveta && naGaveta < valor)
        {
            throw new RegraNegocioException($"A gaveta tem só R$ {NumeroBr.Dinheiro(naGaveta)} em dinheiro: devolva em vale ou faça um reforço antes.");
        }

        var agora = relogio.Agora;
        var troca = new TrocaRegistro
        {
            Id = IdGerador.Novo(),
            LojaId = aberta.LojaId,
            CaixaId = aberta.CaixaId,
            TerminalId = aberta.TerminalId,
            SessaoCaixaId = aberta.Id,
            NumeroCaixa = aberta.NumeroCaixa,
            VendaOrigemId = venda?.VendaId,
            SemVendaOrigem = venda is null,
            ClienteId = clienteId,
            OperadorId = Operador.Id,
            AutorizadoPorId = liberacao?.Supervisor.Id,
            Motivo = pedido.Motivo.Trim(),
            Resolucao = pedido.Resolucao,
            ValorTotal = valor,
            OcorridaEm = agora,
        };
        var itens = pedido.Itens.Select((i, n) => new ItemTrocaRegistro
        {
            Id = IdGerador.Novo(),
            Sequencia = n + 1,
            ItemVendaOrigemId = i.Origem?.ItemVendaId,
            ProdutoId = i.ProdutoId,
            VariacaoId = i.VariacaoId,
            LoteId = i.LoteId,
            Quantidade = i.Quantidade,
            ValorUnitario = i.ValorUnitario,
            ValorTotal = i.ValorTotal,
            Destino = RegrasTroca.Destino(i.Destino),
            Motivo = string.IsNullOrWhiteSpace(i.Motivo) ? null : i.Motivo.Trim(),
        }).ToList();

        ValeTrocaNovo? novo = null;
        string? digitos = null;
        if (ResolucaoTroca.EmiteVale(pedido.Resolucao))
        {
            var dias = await configuracoes.ObterInteiroAsync(ChavesConfiguracao.ValeCompraValidadeDias, lojaId, ChavesConfiguracao.ValeCompraValidadeDiasPadrao, ct);
            digitos = await configuracoes.ObterBoolAsync(ChavesConfiguracao.ValeExigeConferencia, lojaId, ct) ? ConferenciaVale.Gerar() : null;
            novo = new ValeTrocaNovo(Hoje.AddDays(Math.Max(1, dias)), troca.ClienteId, digitos, sessao.LojaCodigo);
        }

        var clienteLocal = await pessoasLocais.EhLocalAsync(troca.ClienteId, ct);
        var auditoria = new List<RegistroAuditoria>();
        if (liberacao is not null)
        {
            auditoria.Add(new RegistroAuditoria("liberacao", Operador.Id, "trocas", troca.Id,
                $"Troca de R$ {NumeroBr.Dinheiro(valor)} ({DescricaoResolucao(pedido.Resolucao)}) liberada por {liberacao.Supervisor.Nome}",
                liberacao.Supervisor.Id, LocalizacaoTroca, liberacao.Motivo));
        }

        var gravada = await repositorioCaixa.RegistrarTrocaAsync(troca, itens, novo,
            (g, eventoId) => FabricaEventosTroca.TrocaRegistrada(g.Troca, g.Itens, g.Vale, g.Emissao, g.Movimento, eventoId, clienteLocal),
            auditoria, ct);
        log.LogInformation("Troca {Troca} registrada: {Resolucao}, R$ {Valor}, evento {Sequencia}", troca.Id, troca.Resolucao, valor, gravada.Sequencia);

        if (gravada.Vale is { } vale)
        {
            var nome = pedido.NomeCliente ?? (clienteId is { } id ? (await consultas.ClienteAsync(id, ct))?.Nome : null);
            var credito = new CreditoTroca(troca.Id, vale.Id, vale.Codigo, digitos, valor, vale.Validade, nome, agora, Operador.Id);
            if (pedido.Resolucao == ResolucaoTroca.TrocaImediata)
            {
                CreditoTrocaPendente = credito;
            }
            else if (await ImprimirValeAsync(credito, valor, ct) is { } avisoVale)
            {
                avisos.Add(avisoVale);
            }
        }
        else if (gravada.Movimento is not null)
        {
            if (await gaveta.AbrirNoMovimentoAsync(ct) is { } avisoGaveta)
            {
                avisos.Add(avisoGaveta);
            }

            if (caixa is not null)
            {
                await caixa.AtualizarGavetaAsync(ct);
            }
        }

        // O comprovante da troca (F3-B49): o que voltou e para onde foi o crédito, depois do vale.
        var nomeCliente = pedido.NomeCliente ?? (clienteId is { } cid ? (await consultas.ClienteAsync(cid, ct))?.Nome : null);
        await ImprimirComprovanteTrocaAsync(pedido, troca.Id, valor, gravada.Vale?.Codigo, nomeCliente, liberacao, agora, avisos, ct);

        await sincronizacao.AcordarAsync(ct);
        return new ResultadoTroca(troca.Id, troca.Resolucao, valor, gravada.Vale?.Codigo, avisos);
    }

    /// <summary>
    /// Imprime o vale do crédito da troca imediata que ficou sem uso (a venda cancelada ou não concluída, a sessão que fecha,
    /// outro Ctrl+T) com o saldo livre, ou com <paramref name="saldo"/>; sem crédito, nada. Devolve os avisos (a impressora,
    /// o crédito retido numa venda suspensa) ou nulo.
    /// <para>
    /// Nunca com mais que o saldo livre (revisão D63 do PR-26; README do PDV › decisão 133): o saldo estimado do vale
    /// (<see cref="RepositorioVales.SaldoEstimadoAsync"/>) já desconta o que as vendas abertas e suspensas deste caixa
    /// lançaram com ele, e o papel sai com o menor dos dois (o resto 0 não sai). Sem isso, a venda suspensa paga com o
    /// crédito deixava um vale ao portador com o valor inteiro, que outro caixa sem internet aceitaria. O que ficou retido
    /// vira o aviso ao operador (<see cref="MensagemCreditoTodoNaSuspensa"/>, <see cref="MensagemCreditoEmParteNaSuspensa"/>).
    /// </para>
    /// </summary>
    public async Task<string?> ImprimirCreditoPendenteAsync(decimal? saldo, CancellationToken ct = default)
    {
        if (await ImprimirCreditoAsync(saldo, ct) is not { } r)
        {
            return null;
        }

        var avisos = new List<string>();
        if (r.Retido > 0m)
        {
            avisos.Add(r.Impresso > 0m ? MensagemCreditoEmParteNaSuspensa(r.Impresso, r.Retido) : MensagemCreditoTodoNaSuspensa);
        }

        if (r.AvisoImpressora is { } aviso)
        {
            avisos.Add(aviso);
        }

        return avisos.Count == 0 ? null : string.Join(" ", avisos);
    }

    /// <summary>
    /// O vale do crédito pendente (ver <see cref="ImprimirCreditoPendenteAsync"/>): o valor impresso (0 = nada saiu), o que
    /// ficou retido em vendas abertas ou suspensas deste caixa e o aviso da impressora; nulo sem crédito.
    /// </summary>
    private async Task<(decimal Impresso, decimal Retido, string? AvisoImpressora)?> ImprimirCreditoAsync(decimal? saldo, CancellationToken ct)
    {
        if (CreditoTrocaPendente is not { } credito)
        {
            return null;
        }

        CreditoTrocaPendente = null;
        var pedido = Math.Max(0m, saldo ?? credito.Valor);
        var resto = pedido;
        if (vales is not null && await vales.SaldoEstimadoAsync(credito.ValeId, ct) is { } livre)
        {
            resto = Math.Max(0m, Math.Min(resto, livre));
        }

        var aviso = resto > 0m ? await ImprimirValeAsync(credito, resto, ct) : null;
        return (resto, pedido - resto, aviso);
    }

    /// <summary>
    /// A saída do app (Alt+F4, a atualização) com o crédito da troca imediata ainda na memória: o vale sai impresso agora,
    /// com o saldo livre (os dígitos só existem aqui; sem isso, se perderiam com o processo). Falso sem crédito (a saída
    /// segue); verdadeiro = a tela segura a saída, mostra <see cref="MensagemCreditoAoSairImprimindo"/> e depois a
    /// <paramref name="mensagem"/>: o aviso da impressora, o vale impresso com o saldo livre
    /// (<see cref="MensagemCreditoAoSair"/>) ou, com o crédito todo numa venda suspensa, que nada saiu
    /// (<see cref="MensagemCreditoTodoNaSuspensa"/>).
    /// </summary>
    public bool ImprimirCreditoAoSair(out Task<string> mensagem)
    {
        if (CreditoTrocaPendente is null)
        {
            mensagem = Task.FromResult(string.Empty);
            return false;
        }

        mensagem = MensagemAoSairAsync();
        return true;

        async Task<string> MensagemAoSairAsync()
        {
            var (impresso, _, avisoImpressora) = await ImprimirCreditoAsync(null, CancellationToken.None) ?? default;
            return impresso > 0m
                ? avisoImpressora ?? MensagemCreditoAoSair(impresso)
                : MensagemCreditoTodoNaSuspensa + " Feche de novo para sair.";
        }
    }

    /// <summary>A permissão que a 2ª via do vale pede ao supervisor, ou nula (o operador tem).</summary>
    public string? PermissaoParaReimprimirVale() => Operador.Tem(PermissoesPdv.Reimprimir) ? null : PermissoesPdv.Reimprimir;

    /// <summary>
    /// A 2ª via do vale (D226): o conteúdo original da fila, com os mesmos dígitos e a marca "2ª VIA" — só do vale que não
    /// saiu (o que saiu e se perdeu se cancela e se emite outro). Pede
    /// <c>pdv.documento.reimprimir</c> (ou a liberação) e grava a auditoria <c>reimpressao</c> (o código, nunca os dígitos).
    /// Depois que a sessão fechou (ou 7 dias), o conteúdo não existe mais: o vale perdido se cancela e se emite outro.
    /// </summary>
    public async Task<IReadOnlyList<string>> ReimprimirValeAsync(string lido, LiberacaoConcedida? liberacao, CancellationToken ct = default)
    {
        if (!Operador.Tem(PermissoesPdv.Reimprimir) && liberacao is null)
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemSemPermissao);
        }

        if (liberacao is not null && !liberacao.Supervisor.Tem(PermissoesPdv.Reimprimir))
        {
            throw new RegraNegocioException($"Liberação negada: {liberacao.Supervisor.Nome} não tem a permissão de reimprimir.");
        }

        var codigo = CodigoDoVale(lido);
        var vale = vales is null ? null : await vales.PorCodigoAsync(codigo, ct);
        var original = vale is null ? null : await repositorioCaixa.OriginalValeAsync(vale.Id, ct);
        if (vale is null || original is null || original.Length == 0)
        {
            throw new RegraNegocioException(
                $"A 2ª via do vale {codigo} não está mais neste caixa (só até o fechamento da sessão): cancele o vale e emita outro com o saldo.");
        }

        if (await repositorioCaixa.ValeJaImpressoAsync(vale.Id, ct))
        {
            throw new RegraNegocioException(
                $"O vale {codigo} já saiu impresso: a 2ª via é só do vale que não saiu. Vale perdido: cancele o vale e emita outro com o saldo.");
        }

        await terminal.RegistrarAuditoriaAsync("reimpressao", Operador.Id, "vales", vale.Id,
            $"2ª via do vale {codigo}" + (liberacao is null ? string.Empty : $", liberada por {liberacao.Supervisor.Nome}"),
            LocalizacaoTroca, liberacao?.Supervisor.Id, ct, liberacao?.Motivo);
        await repositorioCaixa.SubstituirValeNaFilaAsync(vale.Id, ct);
        var avisos = new List<string>();
        if (await impressao.ImprimirAsync(RepositorioCaixa.TipoDocumentoValeSegundaVia, vale.Id, LayoutVale.SegundaVia(original, impressao.Colunas),
                e => $"2ª via do vale não impressa ({e}) — ficou na fila: o F7 da Central › 3 Impressora e gaveta imprime de novo.", ct: ct,
                pendenteSemImpressora: true,
                semImpressora: $"Sem impressora: a 2ª via do vale {codigo} ficou na fila. Configure a impressora e imprima pelo F7 da Central › 3 Impressora e gaveta.") is { } aviso)
        {
            avisos.Add(aviso);
        }

        return avisos;
    }

    /// <summary>
    /// Antes de cancelar a venda deste caixa (D228): a troca registrada aqui, ou a que a nuvem já conhece (a consulta do
    /// estado, D222, 3 s; sem resposta, segue com o que o caixa sabe), barra o cancelamento.
    /// </summary>
    private async Task ExigirSemTrocaAsync(Guid vendaId, string numeroExibicao, CancellationToken ct)
    {
        if (await repositorioCaixa.VendaComTrocaAsync(vendaId, ct))
        {
            throw new RegraNegocioException(RepositorioCaixa.MensagemVendaComTroca);
        }

        // A venda nova da troca imediata que usou o crédito inteiro: o vale nunca saiu, e o estorno o deixaria inútil.
        if (await repositorioCaixa.VendaComCreditoSemValeAsync(vendaId, ct))
        {
            throw new RegraNegocioException(RepositorioCaixa.MensagemVendaComCreditoSemVale);
        }

        if (consultasOnline is null)
        {
            return;
        }

        var estado = await consultasOnline.EstadoVendaAsync(vendaId, ct);
        if (estado.Resposta is { } r)
        {
            if (r.Status == StatusVenda.Cancelada)
            {
                throw new RegraNegocioException($"A venda {numeroExibicao} já foi cancelada (no ERP ou em outro caixa).");
            }

            if (r.Devolucao != "nenhuma")
            {
                throw new RegraNegocioException(RepositorioCaixa.MensagemVendaComTroca);
            }
        }
    }

    /// <summary>
    /// A venda deste caixa para a troca: a projeção <c>vendas_status_pdv</c> (F3-B29) e a consulta do estado na nuvem (D222):
    /// a cancelada fora do caixa não se troca. O já devolvido, com a resposta da nuvem, é o dela mais o das trocas daqui que
    /// ela ainda não tem (<see cref="RepositorioCaixa.DevolvidoNaoEnviadoAsync"/>; nunca menos que o das trocas daqui). Sem
    /// resposta, o das trocas daqui; e a projeção com a devolução <c>total</c> zera o que pode voltar (a parcial que o caixa
    /// não explica vira aviso).
    /// </summary>
    /// <param name="consultarNuvem">Falso na lista pelo documento: só a projeção (a consulta do estado é por venda, 3 s cada).</param>
    private async Task<VendaParaTroca> VendaDoCaixaAsync(VendaOrigemTroca local, int dias, CancellationToken ct, bool consultarNuvem = true)
    {
        var venda = local;
        string? aviso = null;
        var projecao = await consultas.StatusNuvemAsync(venda.VendaId, ct);
        if (projecao is { Cancelada: true })
        {
            venda = venda with { Cancelada = true };
        }

        var respondeu = false;
        if (consultarNuvem && consultasOnline is not null)
        {
            var estado = await consultasOnline.EstadoVendaAsync(venda.VendaId, ct);
            if (estado.Resposta is { } r)
            {
                respondeu = true;
                var devolvidos = r.Itens.ToDictionary(i => i.ItemVendaId, i => DinheiroDoProtocolo(i.QuantidadeDevolvida));
                var naoEnviados = await repositorioCaixa.DevolvidoNaoEnviadoAsync(venda.VendaId, ct);
                venda = venda with
                {
                    Cancelada = venda.Cancelada || r.Status == StatusVenda.Cancelada,
                    Itens = venda.Itens.Select(i => i with
                    {
                        QuantidadeDevolvida = Math.Max(i.QuantidadeDevolvida, devolvidos.GetValueOrDefault(i.ItemVendaId) + naoEnviados.GetValueOrDefault(i.ItemVendaId)),
                    }).ToList(),
                };
            }
            else if (estado.Indisponivel)
            {
                aviso = "Sem resposta da nuvem: a troca segue com o que este caixa sabe da venda.";
            }
        }

        if (!respondeu && projecao?.Devolucao == StatusNuvemVenda.DevolucaoTotal)
        {
            // A nuvem já devolveu a venda inteira (no ERP ou em outro caixa): nada mais volta, nem sem internet.
            venda = venda with { Itens = venda.Itens.Select(i => i with { QuantidadeDevolvida = Math.Max(i.QuantidadeDevolvida, i.Quantidade) }).ToList() };
            aviso = Juntar(aviso, "A nuvem já registrou a devolução total desta venda: não há o que trocar.");
        }
        else if (!respondeu && projecao?.Devolucao == StatusNuvemVenda.DevolucaoParcial && venda.Itens.All(i => i.QuantidadeDevolvida == 0m))
        {
            aviso = Juntar(aviso, "A nuvem já registrou uma devolução parcial desta venda (no ERP ou em outro caixa): confira com o cliente o que já voltou.");
        }

        var exibicao = Venda.FormatarNumeroExibicao(sessao.LojaCodigo, venda.NumeroCaixa, venda.Numero);
        return new VendaParaTroca(venda, exibicao, !RegrasTroca.DentroDoPrazo(venda.DataVenda, Hoje, dias), Online: false, aviso);
    }

    /// <summary>A venda achada na nuvem (outra loja ou outro caixa, F3-Q23): o "só valor" vem do espelho do produto.</summary>
    private async Task<VendaParaTroca> VendaDaNuvemAsync(VendaTroca v, int dias, CancellationToken ct)
    {
        var produtos = await repositorioCaixa.ProdutosDaTrocaAsync(v.Itens.Select(i => i.ProdutoId).ToList(), ct);
        // O devolvido da nuvem mais o das trocas daqui que ela ainda não tem (nunca menos que o de todas as daqui).
        var locais = await repositorioCaixa.DevolvidoNoCaixaAsync(v.Id, ct);
        var naoEnviados = await repositorioCaixa.DevolvidoNaoEnviadoAsync(v.Id, ct);
        var dia = v.DiaOperacional is { } d
            ? DateOnly.ParseExact(d, "yyyy-MM-dd", CultureInfo.InvariantCulture)
            : v.FinalizadaEm is { } f
                ? DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(DateTimeOffset.Parse(f, CultureInfo.InvariantCulture), Fuso).DateTime)
                : Hoje;
        var doCaixa = v.LojaCodigo == sessao.LojaCodigo && v.NumeroCaixa == (sessao.SessaoCaixa?.NumeroCaixa ?? -1);
        var venda = new VendaOrigemTroca(
            v.Id, v.Numero, v.NumeroCaixa, dia, v.ClienteId, v.Status == StatusVenda.Cancelada, doCaixa,
            v.Itens.Select(i => new ItemOrigemTroca(
                i.Id, i.Sequencia, i.ProdutoId, i.VariacaoId, i.LoteId, i.Descricao, DinheiroDoProtocolo(i.Quantidade), DinheiroDoProtocolo(i.ValorLiquido),
                Math.Max(DinheiroDoProtocolo(i.QuantidadeDevolvida) + naoEnviados.GetValueOrDefault(i.Id), locais.GetValueOrDefault(i.Id)), i.Cancelado, i.KitGrupoId,
                i.VasilhameItemOrigemId is not null, produtos.TryGetValue(i.ProdutoId, out var p) && p.SoValor)).ToList(),
            v.BaixaInterna == true);
        return new VendaParaTroca(venda, v.NumeroExibicao, !RegrasTroca.DentroDoPrazo(dia, Hoje, dias), Online: true, null);
    }

    private async Task<int> DiasDoCupomAsync(CancellationToken ct) =>
        sessao.Identidade is { } identidade
            ? await configuracoes.ObterInteiroAsync(ChavesConfiguracao.DiasValidadeCupomTroca, identidade.LojaId, ChavesConfiguracao.DiasValidadeCupomTrocaPadrao, ct)
            : ChavesConfiguracao.DiasValidadeCupomTrocaPadrao;

    private static string Juntar(string? antes, string texto) => antes is null ? texto : $"{antes} {texto}";

    /// <summary>
    /// O vale impresso (LayoutVale; trabalho <c>vale</c> da fila, que guarda os dígitos até o fechamento, D226). Sem
    /// impressora, o trabalho fica <c>pendente</c> (não cancelado): o F7 o imprime quando a impressora for configurada.
    /// </summary>
    private async Task<string?> ImprimirValeAsync(CreditoTroca credito, decimal saldo, CancellationToken ct)
    {
        var lojaId = sessao.Identidade?.LojaId ?? Guid.Empty;
        var dados = new DadosVale(
            sessao.NomeLoja, LayoutVale.TituloTroca, credito.Codigo, credito.Valor, saldo, credito.Validade, credito.EmitidoEm, credito.Digitos,
            credito.Cliente, Operador.Nome,
            await configuracoes.ObterTextoLivreAsync(ChavesConfiguracao.ValeFraseBloqueio, lojaId, ct),
            await configuracoes.ObterTextoLivreAsync(ChavesConfiguracao.ValeRodape, lojaId, ct));
        return await impressao.ImprimirAsync(RepositorioCaixa.TipoDocumentoVale, credito.ValeId, LayoutVale.Gerar(dados, Fuso, impressao.Colunas),
            e => $"Vale {credito.Codigo} não impresso ({e}) — ficou na fila: o F7 da Central › 3 Impressora e gaveta imprime de novo, ou Ctrl+T e leia o vale para a 2ª via.",
            ct: ct, pendenteSemImpressora: true,
            semImpressora: $"Sem impressora: o vale {credito.Codigo} ficou na fila. Configure a impressora e imprima pelo F7 da Central › 3 Impressora e gaveta, ou Ctrl+T e leia o vale para a 2ª via.");
    }

    private static string DescricaoResolucao(string resolucao) => resolucao switch
    {
        ResolucaoTroca.TrocaImediata => "troca imediata",
        ResolucaoTroca.ValeTroca => "vale-troca",
        _ => "dinheiro",
    };

    /// <summary>O número de exibição da venda (<c>L01-C02-000123</c>), ou nulo.</summary>
    private static (int Loja, int Caixa, long Numero)? NumeroExibicao(string texto)
    {
        var partes = texto.ToUpperInvariant().Split('-');
        return partes.Length == 3 && partes[0].StartsWith('L') && partes[1].StartsWith('C')
               && int.TryParse(partes[0].AsSpan(1), NumberStyles.None, CultureInfo.InvariantCulture, out var loja)
               && int.TryParse(partes[1].AsSpan(1), NumberStyles.None, CultureInfo.InvariantCulture, out var caixaNumero)
               && long.TryParse(partes[2], NumberStyles.None, CultureInfo.InvariantCulture, out var numero)
            ? (loja, caixaNumero, numero)
            : null;
    }
}
