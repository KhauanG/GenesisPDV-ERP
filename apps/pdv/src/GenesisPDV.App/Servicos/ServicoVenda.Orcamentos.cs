using System.Globalization;
using System.Text.RegularExpressions;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Fiscal.Validadores;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Eventos;
using GenesisPDV.Sync.Protocolo;
using GenesisPDV.Sync.Push;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Servicos;

/// <summary>
/// O orçamento importado (F3-B63; PDV 24.1; README do PDV › decisão 140).
/// </summary>
/// <param name="Aviso">O que a tela mostra junto (sem internet, vencido, os itens que ficaram de fora); nulo sem aviso.</param>
/// <param name="Sequencias">
/// As linhas que entraram, na ordem do orçamento: a tela pergunta os "Cascos trazidos" de cada retornável, uma de cada vez
/// (PDV 10.12), como na leitura normal.
/// </param>
/// <param name="Importacao">
/// A importação que segue com diálogos (F3-B74; PDV 24.1; README › decisão 145): o primeiro item que pede um diálogo na
/// inclusão e os que vêm depois dele, na ordem do orçamento; nulo quando tudo já entrou. Com ela, a tela abre o diálogo
/// de cada um (<see cref="ServicoVenda.SeguirImportacaoAsync"/>) e o resultado final vem de
/// <see cref="ServicoVenda.ConcluirImportacaoAsync"/>.
/// </param>
public sealed record OrcamentoImportado(
    string Codigo, int Itens, string? Aviso, IReadOnlyList<int> Sequencias, ImportacaoOrcamento? Importacao = null);

/// <summary>
/// Um item do orçamento que entra depois da primeira leva (F3-B74): o que pede um diálogo na inclusão
/// (<see cref="PedeDialogo"/>: complemento obrigatório, lote, peso, combo montável, preço do orçamento vencido) e os
/// seguintes, que entram direto quando a vez deles chega.
/// </summary>
public sealed record ItemDaImportacao(ProdutoResolvido Produto, DadosItemOrcamento Dados, string Descricao, bool PedeDialogo);

/// <summary>
/// A importação do orçamento em andamento (F3-B74; PDV 24.1; README › decisão 145): os itens que faltam, na ordem do
/// orçamento, o que está no diálogo agora, os que ficaram de fora e as linhas que entraram (para os "Cascos trazidos").
/// Só o <see cref="ServicoVenda"/> a altera.
/// </summary>
public sealed class ImportacaoOrcamento
{
    internal ImportacaoOrcamento(string codigo, Guid orcamentoId, bool reservou, IEnumerable<ItemDaImportacao> restantes)
    {
        Codigo = codigo;
        OrcamentoId = orcamentoId;
        Reservou = reservou;
        Fila = new Queue<ItemDaImportacao>(restantes);
    }

    public string Codigo { get; }

    public Guid OrcamentoId { get; }

    internal bool Reservou { get; }

    internal Queue<ItemDaImportacao> Fila { get; }

    /// <summary>O item cujo diálogo está aberto; nulo entre um e outro.</summary>
    public ItemDaImportacao? EmDialogo { get; internal set; }

    internal int Entraram { get; set; }

    internal List<string> Avisos { get; } = [];

    internal List<string> DeFora { get; } = [];

    internal List<int> Sequencias { get; } = [];
}

/// <summary>
/// A renovação da reserva do orçamento da venda suspensa recuperada (F3-B74; PDV 24.1: "a venda suspensa a mantém até
/// vencer, e recuperá-la renova"; README do PDV › decisão 145): <see cref="Recusa"/> com o motivo quando a nuvem (ou o
/// espelho) recusou, e a tela oferece tirar o orçamento ou seguir com os preços da venda; <see cref="Aviso"/> sem
/// resposta da nuvem (o aviso do offline da importação); os dois nulos com a reserva renovada.
/// </summary>
public sealed record RenovacaoOrcamento(string Codigo, string? Recusa, string? Aviso)
{
    public bool Recusada => Recusa is not null;
}

/// <summary>
/// Um orçamento aberto da loja na lista do F9 (o espelho). O salvo neste caixa que ainda espera o número da nuvem (F3-B73)
/// vem com <see cref="Pendente"/> e o código 0: a lista o mostra como "número pendente" e não o importa; com o
/// <c>orcamento.criado_no_caixa</c> recusado pela nuvem (<see cref="Recusado"/>), como "Nº recusado" (README › decisão 144).
/// </summary>
public sealed record OrcamentoAberto(int Codigo, string Nome, decimal Total, DateOnly ValidoAte, bool Vencido, Guid Id = default, bool Recusado = false)
{
    public const string ExibicaoPendente = "Nº pendente";

    public const string ExibicaoRecusado = "Nº recusado";

    public bool Pendente => Codigo == ConsultasVendaLocal.CodigoOrcamentoPendente;

    public string CodigoExibicao => Pendente ? (Recusado ? ExibicaoRecusado : ExibicaoPendente) : ServicoVenda.CodigoOrcamento(Codigo);
}

/// <summary>
/// O orçamento no caixa (PDV 24.1; F3-B63; README do PDV › decisão 140): o F9 › Importar e o <c>ORC</c> + código no campo da
/// venda, só com <c>pdv.orcamento_pdv</c>, o <c>orcamento.criado_no_caixa</c> v1 anunciado (<see cref="RecursoNuvem.OrcamentoR5"/>)
/// e <c>pdv.orcamento.importar</c> no operador. A ordem de <see cref="ImportarOrcamentoAsync"/>: o código; o orçamento do
/// espelho da loja (aberto, ativo, sem exclusão); nenhuma outra venda deste caixa ainda aberta ou suspensa com ele; o canal
/// único online (F3-B60; PDV 24.1): com um <c>orcamento.*</c> deste caixa ainda a subir, nada online (a nuvem não o
/// conhece); senão o <c>GET</c> confere a situação na nuvem (convertido, cancelado, inativo, excluído ou com a reserva de
/// outro caixa recusam; a <c>versao</c> acima da do espelho, o ERP alterou: o caixa sincroniza e pede para importar de
/// novo) e o <c>POST …/reservar</c> segura por 2 h (a recusa recusa; sem resposta, um novo <c>GET</c> diz se a reserva
/// pegou, e só sem nenhuma resposta segue offline com o aviso); os itens pelo catálogo, com o preço e o desconto do
/// orçamento (o vencido pelo cadastro, sem o desconto), o cliente e as observações. Cancelar a venda ou tirar o orçamento
/// dela solta a reserva com melhor esforço; a finalização grava o <c>orcamento.convertido</c> logo depois do
/// <c>venda.finalizada</c>, no mesmo commit.
/// </summary>
public sealed partial class ServicoVenda
{
    public const string MensagemOrcamentoIndisponivel = "Orçamento no caixa chega com a atualização da nuvem (onda R5).";

    public const string MensagemOrcamentoDesligado = "Orçamento no PDV está desligado nesta loja (ERP › Configurações › PDV › Orçamento no PDV).";

    public const string MensagemOrcamentoSemPermissao = "Sem a permissão de importar orçamento (pdv.orcamento.importar).";

    public const string MensagemCodigoOrcamentoInvalido = "Número do orçamento inválido: digite os números (ex.: 321 ou ORC00321).";

    public const string MensagemOrcamentoSemInternet =
        "Sem resposta da nuvem: o orçamento entrou sem a reserva (outro caixa ainda pode importá-lo; confira com o balcão).";

    public const string MensagemOrcamentoVencido = "Orçamento vencido: os itens entraram pelo preço de hoje, sem o desconto do orçamento.";

    public const string MensagemOrcamentoNaoEnviado =
        "O orçamento deste caixa ainda não subiu para a nuvem: entrou sem a reserva (outro caixa ainda não o vê).";

    /// <summary>A <c>versao</c> da nuvem acima da do espelho: o ERP alterou o orçamento depois da última sincronização.</summary>
    public static string MensagemOrcamentoAlterado(string exibicao) =>
        $"Orçamento {exibicao} foi alterado no ERP: aguarde a sincronização e importe de novo em alguns segundos.";

    /// <summary><c>ORC</c> + código no campo da venda (como o <c>VC</c> do vale): os dígitos, com ou sem os zeros.</summary>
    private static readonly Regex CodigoOrc = new("^ORC0*([0-9]{1,10})$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private static readonly Regex CodigoOrcamentoSoDigitos = new("^0*([0-9]{1,10})$", RegexOptions.CultureInvariant);

    /// <summary>"ORC00321": o código do orçamento como o cupom e o ERP mostram.</summary>
    public static string CodigoOrcamento(int codigo) => "ORC" + codigo.ToString("D5", CultureInfo.InvariantCulture);

    /// <summary>O texto lido é um <c>ORC</c> + código (o campo da venda passa a importar em vez de procurar o produto).</summary>
    public static bool EhCodigoOrcamento(string? lido) => lido is not null && CodigoOrc.IsMatch(lido.Trim());

    /// <summary>O código do orçamento digitado (<c>ORC00321</c>, <c>orc321</c> ou <c>321</c>), ou nulo.</summary>
    public static int? LerCodigoOrcamento(string? lido)
    {
        var texto = lido?.Trim() ?? string.Empty;
        var m = CodigoOrc.Match(texto);
        if (!m.Success)
        {
            m = CodigoOrcamentoSoDigitos.Match(texto);
        }

        return m.Success && long.TryParse(m.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var n) && n is >= 1 and <= int.MaxValue
            ? (int)n
            : null;
    }

    /// <summary>A chave <c>pdv.orcamento_pdv</c> da loja (sem o recurso da onda).</summary>
    public async Task<bool> OrcamentoNaLojaAsync(CancellationToken ct = default) =>
        sessao.Identidade is { } identidade && await configuracoes.ObterBoolAsync(ChavesConfiguracao.OrcamentoPdv, identidade.LojaId, ct);

    /// <summary>A onda R5 anunciada: o <c>orcamento.criado_no_caixa</c> v1 (o <c>orcamento.convertido</c> vem junto, desde o F3-B65).</summary>
    public Task<bool> RecursoOrcamentoAsync(CancellationToken ct = default) =>
        repositorioCaixa.RecursoDisponivelAsync(RecursoNuvem.OrcamentoR5.Tipo, RecursoNuvem.OrcamentoR5.Versao, ct);

    /// <summary>O F9 e o <c>ORC</c> + código: a chave da loja e o recurso da onda (a permissão é conferida na importação).</summary>
    public async Task<bool> OrcamentoDisponivelAsync(CancellationToken ct = default) =>
        await OrcamentoNaLojaAsync(ct) && await RecursoOrcamentoAsync(ct);

    /// <summary>
    /// A pergunta "Nº do orçamento" no início da venda (PDV 24.1): <c>vendas.solicita_id_orcamento</c> e
    /// <c>pdv.orcamento_pdv</c> ligadas, o recurso da onda e a permissão do operador; senão a venda começa direto.
    /// </summary>
    public async Task<bool> PerguntaOrcamentoNoInicioAsync(CancellationToken ct = default) =>
        !VendaAberta && sessao.Identidade is { } identidade && Operador.Tem(PermissoesPdv.OrcamentoImportar)
        && await configuracoes.ObterBoolAsync(ChavesConfiguracao.SolicitaIdOrcamento, identidade.LojaId, ct)
        && await OrcamentoDisponivelAsync(ct);

    /// <summary>
    /// Os orçamentos abertos da loja (o espelho), para a lista do F9. O salvo neste caixa com o número pendente na linha local
    /// é resolvido antes (F3-B73): o número que já chegou no resultado do evento entra na linha e na lista (o operador não
    /// espera o próximo pull para importá-lo); com o evento recusado pela nuvem, "Nº recusado"; descartado no ERP, fora da
    /// lista (a nuvem nunca terá o orçamento).
    /// </summary>
    public async Task<IReadOnlyList<OrcamentoAberto>> OrcamentosAbertosAsync(CancellationToken ct = default)
    {
        if (sessao.Identidade is not { } identidade)
        {
            return [];
        }

        var hoje = Hoje;
        var linhas = await consultas.OrcamentosAbertosAsync(identidade.LojaId, ct);
        var pendentes = new List<Guid>();
        var codigos = new Dictionary<Guid, int>();
        foreach (var o in linhas.Where(o => o.Codigo == ConsultasVendaLocal.CodigoOrcamentoPendente))
        {
            if (await consultas.NumeroDoOrcamentoCriadoAsync(o.Id, ct) is { } chegou)
            {
                codigos[o.Id] = chegou;
            }
            else
            {
                pendentes.Add(o.Id);
            }
        }

        var recusados = await consultas.OrcamentosCriadosRecusadosAsync(pendentes, ct);
        return
        [
            .. linhas
                .Where(o => !(recusados.TryGetValue(o.Id, out var descartado) && descartado))
                .Select(o => new OrcamentoAberto(codigos.GetValueOrDefault(o.Id, o.Codigo), o.Nome, o.Total, o.ValidoAte, o.ValidoAte < hoje, o.Id,
                    recusados.ContainsKey(o.Id)))
                .OrderBy(o => !o.Pendente).ThenByDescending(o => o.Codigo),
        ];
    }

    /// <summary>Importa o orçamento <paramref name="lido"/> na venda (a ordem está no resumo da classe).</summary>
    public async Task<OrcamentoImportado> ImportarOrcamentoAsync(string lido, CancellationToken ct = default)
    {
        if (!Operador.Tem(PermissoesPdv.OrcamentoImportar))
        {
            throw new RegraNegocioException(MensagemOrcamentoSemPermissao);
        }

        if (!await RecursoOrcamentoAsync(ct))
        {
            throw new RegraNegocioException(MensagemOrcamentoIndisponivel);
        }

        if (!await OrcamentoNaLojaAsync(ct))
        {
            throw new RegraNegocioException(MensagemOrcamentoDesligado);
        }

        if (Atual is { Aberta: true, Orcamento: { } jaNaVenda })
        {
            throw new RegraNegocioException($"A venda já tem o orçamento {jaNaVenda.Codigo}: um orçamento por venda.");
        }

        var codigo = LerCodigoOrcamento(lido) ?? throw new RegraNegocioException(MensagemCodigoOrcamentoInvalido);
        var exibicao = CodigoOrcamento(codigo);
        var identidade = sessao.Identidade ?? throw new RegraNegocioException("Terminal sem identidade: ative o caixa antes de importar.");
        var local = await consultas.OrcamentoAsync(identidade.LojaId, codigo, ct)
            ?? throw new RegraNegocioException($"Orçamento {exibicao} não encontrado nesta loja (confira o número ou espere a sincronização).");
        var orcamento = local.Orcamento;
        ConferirSituacaoLocal(orcamento, exibicao);

        // A reserva da nuvem não separa duas vendas deste caixa (o mesmo terminal renova): a trava é local.
        if (await consultas.VendaAbertaComOrcamentoAsync(orcamento.Id, Atual?.Id, ct) is { } outra)
        {
            throw new RegraNegocioException(outra.Suspensa
                ? $"Orçamento {exibicao} está na venda suspensa nº {outra.NumeroExibicao}: recupere-a (Ctrl+Shift+Espaço) ou cancele-a antes."
                : $"Orçamento {exibicao} já está na venda nº {outra.NumeroExibicao} deste caixa.");
        }

        var avisos = new List<string>();
        var (reservou, vencidoNaNuvem) = await ReservarNaNuvemAsync(orcamento, exibicao, avisos, ct);
        var vencido = vencidoNaNuvem ?? orcamento.ValidoAte < Hoje;
        List<string> deFora;
        IReadOnlyList<int> sequencias;
        List<ItemDaImportacao> restantes;
        try
        {
            var (vinculo, todos, foraDaImportacao) = await MontarImportacaoAsync(local, exibicao, vencido, ct);
            deFora = foraDaImportacao;
            if (todos.Count == 0)
            {
                throw new RegraNegocioException(MensagemNenhumItemEntrou(exibicao, deFora));
            }

            // F3-B74: a primeira leva vai até o primeiro item que pede diálogo (num commit só, com o vínculo); dali em
            // diante, um por vez na ordem do orçamento, cada diálogo pela tela.
            var leva = todos.TakeWhile(i => !i.PedeDialogo).ToList();
            restantes = [.. todos.Skip(leva.Count)];
            var itens = leva.Select(i => (i.Produto, i.Dados)).ToList();

            var (clienteId, documento) = await ClienteDoOrcamentoAsync(orcamento, ct);
            var observacao = ObservacaoDoOrcamento(orcamento);
            var agora = relogio.Agora;
            var importadas = new List<int>();
            IReadOnlyCollection<Guid> Importar(Venda v)
            {
                importadas.Clear();
                v.VincularOrcamento(vinculo);
                foreach (var (produto, dados) in itens)
                {
                    importadas.Add(v.AdicionarItem(produto, dados.Quantidade, null, agora, orcamento: dados).Sequencia);
                }

                v.AplicarDadosDoOrcamento(clienteId, documento, orcamento.Nome, observacao, agora);
                return [.. itens.Select(i => i.Produto.Produto.Id).Distinct()];
            }

            await AbrirVendaSeNecessarioAsync(Importar, ct);
            await ExecutarAsync(Importar, null, ct, (_, produtos) => produtos);
            sequencias = [.. importadas];
        }
        catch
        {
            if (reservou)
            {
                await SoltarReservaOrcamentoAsync(orcamento.Id);
            }

            throw;
        }

        if (vencido)
        {
            avisos.Add(MensagemOrcamentoVencido);
        }

        log.LogInformation("Orçamento {Codigo} importado na venda ({Reserva})", exibicao, reservou ? "reservado" : "sem reserva");
        if (restantes.Count > 0)
        {
            var importacao = new ImportacaoOrcamento(exibicao, orcamento.Id, reservou, restantes) { Entraram = sequencias.Count };
            importacao.Avisos.AddRange(avisos);
            importacao.DeFora.AddRange(deFora);
            importacao.Sequencias.AddRange(sequencias);
            return new OrcamentoImportado(exibicao, sequencias.Count, null, sequencias, importacao);
        }

        if (deFora.Count > 0)
        {
            avisos.Add(AvisoItensDeFora(deFora));
        }

        return new OrcamentoImportado(exibicao, sequencias.Count, avisos.Count == 0 ? null : string.Join(" ", avisos), sequencias);
    }

    /// <summary>
    /// Segue a importação com diálogos (F3-B74; PDV 24.1; README › decisão 145): os itens que entram direto entram, um
    /// commit cada, até o próximo que pede diálogo, que vai pelo mesmo caminho da leitura normal
    /// (<see cref="IncluirResolvidoAsync"/>) com o item do orçamento guardado para a inclusão: o resultado diz o diálogo
    /// que a tela abre, e ela chama <see cref="ConcluirItemDaImportacao"/> com a linha incluída ou
    /// <see cref="DesistirDoItemDaImportacao"/> no Esc. Nulo: a fila acabou (a tela chama
    /// <see cref="ConcluirImportacaoAsync"/>). O item recusado (o estoque com o bloqueio, a regra do Core) fica de fora
    /// com o motivo, como os da montagem, e os outros seguem.
    /// </summary>
    public async Task<ResultadoEntrada?> SeguirImportacaoAsync(ImportacaoOrcamento importacao, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(importacao);
        while (importacao.Fila.TryDequeue(out var item))
        {
            importacao.EmDialogo = null;
            _itemOrcamentoEmDialogo = null;
            try
            {
                if (Atual is not { Aberta: true, Orcamento: { } vinculo } || vinculo.OrcamentoId != importacao.OrcamentoId)
                {
                    throw new RegraNegocioException("a venda não tem mais o orçamento");
                }

                if (!item.PedeDialogo)
                {
                    var direto = await IncluirAsync(item.Produto, item.Dados.Quantidade, null, null, ct, orcamento: item.Dados);
                    RegistrarEntrada(importacao, direto);
                    continue;
                }

                importacao.EmDialogo = item;
                _itemOrcamentoEmDialogo = (item.Produto.Produto.Id, item.Dados);
                var resultado = await IncluirResolvidoAsync(item.Produto, item.Dados.Quantidade, null, ct: ct);
                if (resultado.Tipo == TipoResultadoEntrada.ItemIncluido)
                {
                    ConcluirItemDaImportacao(importacao, resultado.Item);
                    continue;
                }

                return resultado;
            }
            catch (RegraNegocioException e)
            {
                // O item da vez, com ou sem diálogo: o que entra direto e a recusa do vínculo (antes de o diálogo ser
                // marcado) também ficam de fora com o motivo, em vez de sumir do aviso.
                importacao.EmDialogo = item;
                DesistirDoItemDaImportacao(importacao, e.Message.TrimEnd('.'));
            }
        }

        importacao.EmDialogo = null;
        _itemOrcamentoEmDialogo = null;
        return null;
    }

    /// <summary>O item do diálogo entrou (a linha; no combo, a primeira): a importação segue com o próximo.</summary>
    public void ConcluirItemDaImportacao(ImportacaoOrcamento importacao, ItemVenda? item)
    {
        ArgumentNullException.ThrowIfNull(importacao);
        if (item is not null)
        {
            RegistrarEntrada(importacao, item);
        }

        importacao.EmDialogo = null;
        _itemOrcamentoEmDialogo = null;
    }

    /// <summary>O Esc no diálogo do item (ou a recusa dele): o item fica de fora com o aviso, e os outros seguem.</summary>
    public void DesistirDoItemDaImportacao(ImportacaoOrcamento importacao, string motivo = MotivoDialogoCancelado)
    {
        ArgumentNullException.ThrowIfNull(importacao);
        var item = importacao.EmDialogo;
        importacao.EmDialogo = null;
        _itemOrcamentoEmDialogo = null;
        if (item is not null)
        {
            importacao.DeFora.Add($"{item.Descricao}: {motivo}");
        }
    }

    /// <summary>O motivo do item que ficou de fora porque o operador desistiu do diálogo dele (o Esc).</summary>
    public const string MotivoDialogoCancelado = "diálogo cancelado";

    /// <summary>
    /// O fim da importação com diálogos (F3-B74): o resultado com o aviso de tudo (sem internet, vencido, os itens de
    /// fora). Sem nenhum item do orçamento na venda (os diálogos cancelados), a venda sai do orçamento
    /// (<see cref="Venda.DesvincularOrcamentoSemItens"/>), a reserva é solta e a recusa diz o porquê, como a importação sem
    /// item possível.
    /// </summary>
    public async Task<OrcamentoImportado> ConcluirImportacaoAsync(ImportacaoOrcamento importacao, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(importacao);
        importacao.EmDialogo = null;
        _itemOrcamentoEmDialogo = null;
        var avisos = new List<string>(importacao.Avisos);
        if (importacao.Entraram == 0)
        {
            if (Atual is { Aberta: true, Orcamento: { } vinculo } && vinculo.OrcamentoId == importacao.OrcamentoId)
            {
                await ExecutarAsync(v => v.DesvincularOrcamentoSemItens(), ct);
            }

            if (importacao.Reservou)
            {
                await SoltarReservaOrcamentoAsync(importacao.OrcamentoId);
            }

            throw new RegraNegocioException(MensagemNenhumItemEntrou(importacao.Codigo, importacao.DeFora));
        }

        if (importacao.DeFora.Count > 0)
        {
            avisos.Add(AvisoItensDeFora(importacao.DeFora));
        }

        return new OrcamentoImportado(
            importacao.Codigo, importacao.Entraram, avisos.Count == 0 ? null : string.Join(" ", avisos), [.. importacao.Sequencias]);
    }

    private static void RegistrarEntrada(ImportacaoOrcamento importacao, ItemVenda item)
    {
        importacao.Entraram++;
        importacao.Sequencias.Add(item.Sequencia);
    }

    private static string MensagemNenhumItemEntrou(string exibicao, IReadOnlyCollection<string> deFora) =>
        $"Orçamento {exibicao}: nenhum item pode entrar por aqui ({string.Join("; ", deFora)}).";

    /// <summary>
    /// O item do orçamento no diálogo da inclusão agora (F3-B74): a inclusão do mesmo produto
    /// (<see cref="IncluirAsync"/>, <see cref="IncluirComboAsync"/>) leva o vínculo e o preço dele. Só a tela da importação
    /// o põe (<see cref="SeguirImportacaoAsync"/>), e ele sai quando o item entra, quando o operador desiste e no fim.
    /// </summary>
    private (Guid ProdutoId, DadosItemOrcamento Dados)? _itemOrcamentoEmDialogo;

    /// <summary>
    /// O item do orçamento que esta inclusão leva: o do diálogo, do mesmo produto, com o orçamento dele ainda na venda e
    /// sem linha viva dele (a segunda inclusão do produto, depois, entra pelo cadastro). No pesável, o peso digitado ou
    /// lido acima do orçamento passa a ser a quantidade do orçamento na linha: o preço por quilo dele vale no peso todo
    /// (o abaixo reduz o desconto do orçamento na proporção, como a quantidade reduzida).
    /// </summary>
    private DadosItemOrcamento? ItemOrcamentoDaInclusao(ProdutoVenda produto, decimal quantidade)
    {
        if (_itemOrcamentoEmDialogo is not { } pendente
            || pendente.ProdutoId != produto.Id
            || Atual is not { Orcamento: { } vinculo } venda
            || vinculo.OrcamentoId != pendente.Dados.OrcamentoId
            || venda.Itens.Any(i => !i.Cancelado && i.Orcamento?.ItemOrcamentoId == pendente.Dados.ItemOrcamentoId))
        {
            return null;
        }

        var dados = pendente.Dados;

        return produto.Pesavel && quantidade > dados.Quantidade ? dados with { Quantidade = quantidade } : dados;
    }

    /// <summary>
    /// Renova a reserva do orçamento da venda recuperada da suspensão (F3-B74; PDV 24.1; README › decisão 145): a mesma
    /// consulta e o mesmo <c>POST …/reservar</c> da importação (<see cref="ReservarNaNuvemAsync"/>; o mesmo terminal
    /// renova a dele). Reservou, segue sem nada; sem resposta, o aviso do offline; o ERP alterou o orçamento (o espelho
    /// difere do que a venda importou, ou a versão nova na nuvem que o espelho ainda não tem), outro caixa o segura, ou ele
    /// deixou de estar aberto (na nuvem ou já no espelho): a recusa com o motivo, e a tela oferece tirar o orçamento (a
    /// regra do F4) ou seguir com os preços que estão na venda (a nuvem decide no <c>orcamento.convertido</c>, como no
    /// offline). Nada muda na venda aqui. Nulo sem venda com orçamento.
    /// </summary>
    public async Task<RenovacaoOrcamento?> RenovarReservaOrcamentoAsync(CancellationToken ct = default)
    {
        if (Atual is not { Aberta: true, Orcamento: { } vinculo } venda)
        {
            return null;
        }

        var local = await consultas.OrcamentoPorIdAsync(vinculo.OrcamentoId, ct);
        try
        {
            if (local is null)
            {
                throw new RegraNegocioException($"Orçamento {vinculo.Codigo} não está mais nesta loja (excluído no ERP?).");
            }

            ConferirSituacaoLocal(local.Orcamento, vinculo.Codigo);

            // A alteração do ERP que o pull já trouxe (a reserva da importação venceu, ou o ERP a liberou, e o orçamento foi
            // editado): o espelho não confere mais com o que a venda importou. Sem migração: os valores de cada linha já
            // ficam na venda (itens_venda_orcamento_locais), e a versão que a própria reserva sobe não entra na conta.
            if (OrcamentoMudouDesdeAImportacao(venda, vinculo, local))
            {
                throw new RegraNegocioException(MensagemOrcamentoAlterado(vinculo.Codigo));
            }

            var avisos = new List<string>();
            await ReservarNaNuvemAsync(local.Orcamento, vinculo.Codigo, avisos, ct, renovacao: true);
            log.LogInformation("Reserva do orçamento {Codigo} renovada na recuperação ({Situacao})", vinculo.Codigo,
                avisos.Count == 0 ? "reservado" : "sem reserva");
            return new RenovacaoOrcamento(vinculo.Codigo, null, avisos.Count == 0 ? null : string.Join(" ", avisos));
        }
        catch (RegraNegocioException e)
        {
            // A versão nova na nuvem: aqui não se importa de novo (os itens já estão na venda), então o texto é outro.
            var motivo = e.Message == MensagemOrcamentoAlterado(vinculo.Codigo)
                ? $"Orçamento {vinculo.Codigo} foi alterado no ERP depois da importação."
                : e.Message;
            log.LogInformation("Reserva do orçamento {Codigo} recusada na recuperação: {Motivo}", vinculo.Codigo, motivo);
            return new RenovacaoOrcamento(vinculo.Codigo, motivo, null);
        }
    }

    /// <summary>
    /// O orçamento do espelho difere do que a venda importou (F3-B74; README › decisão 145): o desconto do total (fora do
    /// vencido, que importou sem ele) e a soma dos <c>valor_total</c> do vínculo (a base da parcela; pega também o item
    /// incluído ou excluído no ERP) e, em cada linha da venda que veio do orçamento (a cancelada também: o que ela guarda é
    /// o que o orçamento dizia), a quantidade, o preço, o desconto do item e o valor contra o item vivo do espelho (o item
    /// que sumiu do espelho também conta). A quantidade do pesável acima da do orçamento é a do peso (a linha passou a ser a
    /// quantidade do orçamento, <see cref="ItemOrcamentoDaInclusao"/>), então só a menor conta.
    /// </summary>
    private static bool OrcamentoMudouDesdeAImportacao(Venda venda, VinculoOrcamento vinculo, OrcamentoLocal local)
    {
        if ((!vinculo.Vencido && local.Orcamento.DescontoValor != vinculo.DescontoValor)
            || local.Itens.Sum(i => i.ValorTotal) != vinculo.BaseValorTotal)
        {
            return true;
        }

        var doEspelho = local.Itens.ToDictionary(i => i.Id);
        foreach (var linha in venda.Itens)
        {
            if (linha.Orcamento is not { } dados || dados.OrcamentoId != vinculo.OrcamentoId)
            {
                continue;
            }

            if (!doEspelho.TryGetValue(dados.ItemOrcamentoId, out var item)
                || item.PrecoUnitario != dados.PrecoUnitario
                || item.ValorTotal != dados.ValorTotal
                || (!vinculo.Vencido && item.DescontoItem != dados.DescontoItem)
                || (item.Quantidade != dados.Quantidade && !(linha.Fracionavel && dados.Quantidade > item.Quantidade)))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>A pergunta da tela quando a renovação foi recusada (F3-B74).</summary>
    public static string PerguntaRenovacaoRecusada(RenovacaoOrcamento renovacao)
    {
        ArgumentNullException.ThrowIfNull(renovacao);
        return $"{renovacao.Recusa} Tirar o orçamento {renovacao.Codigo} da venda (os itens dele saem cancelados)? "
               + "Não: a venda segue com os preços que estão nela, e a nuvem confere o orçamento ao receber a venda.";
    }

    /// <summary>
    /// O canal único online do orçamento (F3-B60; PDV 24.1; a ordem está no resumo da classe). Devolve se reservou e o
    /// <c>vencido</c> da nuvem (nulo sem resposta: vale o do espelho); recusa com a mensagem do motivo. Os avisos (sem
    /// internet, evento a subir) vão para <paramref name="avisos"/>.
    /// </summary>
    private async Task<(bool Reservou, bool? Vencido)> ReservarNaNuvemAsync(
        OrcamentoRegistro orcamento, string exibicao, List<string> avisos, CancellationToken ct, bool renovacao = false)
    {
        if (consultasOnline is null)
        {
            return (false, null);
        }

        // O orçamento criado neste caixa que ainda não subiu: a nuvem ainda não o tem (a consulta daria "não encontrado").
        if (await consultas.OrcamentoComEventoPendenteAsync(orcamento.Id, ct))
        {
            avisos.Add(MensagemOrcamentoNaoEnviado);
            return (false, null);
        }

        // Antes de reservar: a situação e a versão na nuvem (o espelho pode estar atrasado). A versão da resposta do POST
        // não serve para isso: a própria reserva a sobe.
        var consulta = await consultasOnline.ConsultarOrcamentoAsync(orcamento.Codigo, ct);
        if (consulta.Recusa is { } recusaConsulta)
        {
            throw new RegraNegocioException(MensagemRecusaOrcamento(recusaConsulta, exibicao));
        }

        if (consulta.Resposta is { } naNuvem)
        {
            ConferirSituacaoNaNuvem(naNuvem, exibicao);
            // Na renovação (F3-B74), a reserva vigente deste caixa segura o orçamento desde a importação ou a última
            // renovação, e o ERP não o edita com ela: a versão acima da do espelho é a que a própria reserva subiu (o pull
            // ainda não a trouxe), não uma alteração. Sem a reserva (vencida ou liberada no ERP), a versão nova conta.
            if (naNuvem.Versao > orcamento.Versao && !(renovacao && naNuvem.Reserva is { Propria: true }))
            {
                sincronizacao.SincronizarAgora();
                throw new RegraNegocioException(MensagemOrcamentoAlterado(exibicao));
            }
        }

        var reserva = await consultasOnline.ReservarOrcamentoAsync(orcamento.Id, IdGerador.Novo(), ct);
        if (reserva.Recusa is { } recusa)
        {
            throw new RegraNegocioException(MensagemRecusaOrcamento(recusa, exibicao));
        }

        if (reserva.Resposta is { } resposta)
        {
            return (true, resposta.Vencido);
        }

        // Sem resposta do POST (o prazo estourou, a rede caiu no meio): a reserva pode ter pegado ou não. O GET de novo diz;
        // a de outro caixa, ou o orçamento que deixou de estar aberto, recusa; só sem nenhuma resposta segue offline.
        var depois = await consultasOnline.ConsultarOrcamentoAsync(orcamento.Codigo, ct);
        if (depois.Resposta is { } releitura)
        {
            ConferirSituacaoNaNuvem(releitura, exibicao);
            if (releitura.Reserva is { Propria: true })
            {
                return (true, releitura.Vencido);
            }
        }

        avisos.Add(MensagemOrcamentoSemInternet);
        return (false, depois.Resposta?.Vencido ?? consulta.Resposta?.Vencido);
    }

    /// <summary>A situação do orçamento na nuvem (o <c>GET</c>): o que não pode entrar recusa, como a recusa da reserva.</summary>
    private static void ConferirSituacaoNaNuvem(RespostaOrcamentoOnline naNuvem, string exibicao)
    {
        if (naNuvem.Excluido)
        {
            throw new RegraNegocioException($"Orçamento {exibicao} foi excluído no ERP.");
        }

        switch (naNuvem.Status)
        {
            case "convertido":
                throw new RegraNegocioException($"Orçamento {exibicao} já foi convertido em venda.");
            case "cancelado":
                throw new RegraNegocioException($"Orçamento {exibicao} está cancelado.");
            case not "aberto":
                throw new RegraNegocioException($"Orçamento {exibicao} não está aberto na nuvem ({naNuvem.Status}).");
        }

        if (!naNuvem.Ativo)
        {
            throw new RegraNegocioException($"Orçamento {exibicao} está inativo.");
        }

        if (naNuvem.Reserva is { Propria: false } deOutro)
        {
            throw new RegraNegocioException($"Orçamento {exibicao} está em uso no caixa {deOutro.NumeroCaixa}: termine ou cancele a venda lá.");
        }
    }

    /// <summary>
    /// O cliente do orçamento (como a conversão do ERP, README da API › decisão 291): a pessoa do orçamento, se está no
    /// espelho e ativa, com o documento dela quando válido; senão nenhum (a venda leva o nome do orçamento na nota).
    /// </summary>
    private async Task<(Guid? ClienteId, string? Documento)> ClienteDoOrcamentoAsync(OrcamentoRegistro orcamento, CancellationToken ct)
    {
        if (orcamento.PessoaId is not { } pessoaId || await consultas.ClienteAsync(pessoaId, ct) is not { Ativa: true } pessoa)
        {
            return (null, null);
        }

        var doc = CnpjValidador.Normalizar(pessoa.CpfCnpj);
        var documento = (doc.Length == 11 && CpfValidador.Validar(doc)) || (doc.Length == 14 && CnpjValidador.Validar(doc)) ? doc : null;
        return (pessoa.Id, documento);
    }

    /// <summary>As observações e as condições de pagamento do orçamento, como a conversão do ERP as põe na venda.</summary>
    private static string? ObservacaoDoOrcamento(OrcamentoRegistro orcamento)
    {
        var partes = new[]
        {
            string.IsNullOrWhiteSpace(orcamento.Observacoes) ? null : orcamento.Observacoes.Trim(),
            string.IsNullOrWhiteSpace(orcamento.CondicoesPagamento) ? null : "Condições de pagamento: " + orcamento.CondicoesPagamento.Trim(),
        };
        var texto = string.Join("\n", partes.Where(p => p is not null));
        return texto.Length == 0 ? null : texto;
    }

    /// <summary>
    /// Tira o orçamento da venda (F3-B63; Ctrl+Del no F9): as linhas dele saem canceladas pelo caminho do F4, então a regra
    /// do cancelamento de item vale aqui também (PDV 13.1): sem a <paramref name="liberacao"/>, o operador precisa poder
    /// cancelar item sozinho (<see cref="CancelarItemExigeLiberacaoAsync"/>); com ela, o supervisor precisa de
    /// <c>pdv.venda.cancelar_item</c>. O mesmo commit grava a auditoria <c>item_cancelado</c> de cada linha (e a
    /// <c>liberacao</c>); depois, solta a reserva com melhor esforço.
    /// </summary>
    public async Task RemoverOrcamentoAsync(LiberacaoConcedida? liberacao = null, CancellationToken ct = default)
    {
        if (liberacao is null && await CancelarItemExigeLiberacaoAsync(ct))
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemSemPermissao);
        }

        if (liberacao is not null && !liberacao.Supervisor.Tem(PermissoesPdv.CancelarItem))
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão para cancelar item.");
        }

        var agora = relogio.Agora;
        var removido = await ExecutarAsync(
            v => v.RemoverOrcamento(Operador.Id, agora, Limite, liberacao?.Motivo, liberacao?.Supervisor.Id),
            (v, r) =>
            {
                if (r is null)
                {
                    return [];
                }

                var comLiberacao = liberacao is null ? string.Empty : $" com liberação de {liberacao.Supervisor.Nome}";
                var auditorias = r.Linhas
                    .Select(i => new RegistroAuditoria("item_cancelado", Operador.Id, "item_venda", i.Id,
                        $"Item {i.Sequencia} cancelado na venda {v.NumeroExibicao} (orçamento {r.Vinculo.Codigo} removido){comLiberacao}",
                        liberacao?.Supervisor.Id))
                    .ToList();
                if (liberacao is not null)
                {
                    auditorias.Add(new RegistroAuditoria("liberacao", Operador.Id, "vendas", v.Id,
                        $"Orçamento {r.Vinculo.Codigo} removido da venda {v.NumeroExibicao} liberado pelo supervisor", liberacao.Supervisor.Id,
                        "PDV › Venda", liberacao.Motivo));
                }

                return auditorias;
            },
            ct);
        await SoltarReservaOrcamentoAsync(removido?.OrcamentoId);
    }

    /// <summary>
    /// O <c>orcamento.convertido</c> da venda finalizada que importou o orçamento (F3-B63), para o mesmo commit do
    /// <c>venda.finalizada</c>; nenhum sem orçamento ou com a nuvem que deixou de aceitar o tipo (a venda leva o
    /// <c>orcamento_id</c> e o ERP é avisado pelo <c>ORCAMENTO_DESCONHECIDO</c>/conversão pendente).
    /// </summary>
    private async Task<IReadOnlyList<EventoParaOutbox>> EventosDoOrcamentoAsync(Venda venda, CancellationToken ct)
    {
        if (venda.OrcamentoId is null)
        {
            return [];
        }

        if (!await repositorioCaixa.TipoAceitoAsync("orcamento.convertido", 1, ct))
        {
            log.LogWarning("Venda {Numero}: a nuvem não aceita o orcamento.convertido; a conversão fica só no orcamento_id da venda", venda.NumeroExibicao);
            return [];
        }

        return [FabricaEventos.OrcamentoConvertido(venda, IdGerador.Novo())];
    }

    /// <summary>
    /// <c>DELETE …/reservar</c> com melhor esforço (F3-B60): offline, a reserva vence sozinha em 2 h. Nunca falha para a
    /// tela; a falha fica no log.
    /// </summary>
    private async Task SoltarReservaOrcamentoAsync(Guid? orcamentoId)
    {
        if (orcamentoId is not { } id || consultasOnline is null)
        {
            return;
        }

        try
        {
            var resultado = await consultasOnline.LiberarReservaOrcamentoAsync(id, IdGerador.Novo(), CancellationToken.None);
            if (resultado.Resposta is null)
            {
                log.LogInformation("Reserva do orçamento {Orcamento} não solta agora ({Motivo}): vence sozinha em 2 h", id, resultado.Codigo ?? "sem resposta");
            }
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogWarning(e, "Falha ao soltar a reserva do orçamento {Orcamento}", id);
        }
    }

    private static void ConferirSituacaoLocal(OrcamentoRegistro orcamento, string exibicao)
    {
        if (orcamento.Status == "convertido")
        {
            throw new RegraNegocioException($"Orçamento {exibicao} já foi convertido em venda.");
        }

        if (orcamento.Status == "cancelado")
        {
            throw new RegraNegocioException($"Orçamento {exibicao} está cancelado.");
        }

        if (!orcamento.Ativo)
        {
            throw new RegraNegocioException($"Orçamento {exibicao} está inativo.");
        }
    }

    /// <summary>O 409 <c>ORCAMENTO_INDISPONIVEL</c> (<c>detalhes.motivo</c>) e o 404 da nuvem, em texto para o operador.</summary>
    private static string MensagemRecusaOrcamento(ErroSyncException recusa, string exibicao)
    {
        string? Detalhe(string nome) =>
            recusa.Erro?.Detalhes is { ValueKind: System.Text.Json.JsonValueKind.Object } d && d.TryGetProperty(nome, out var v) ? v.ToString() : null;

        return (recusa.Codigo, Detalhe("motivo")) switch
        {
            ("ORCAMENTO_INDISPONIVEL", "reservado") => Detalhe("numero_caixa") is { } caixa
                ? $"Orçamento {exibicao} está em uso no caixa {caixa}: termine ou cancele a venda lá."
                : $"Orçamento {exibicao} está em uso em outro caixa.",
            ("ORCAMENTO_INDISPONIVEL", "convertido") => $"Orçamento {exibicao} já foi convertido em venda.",
            ("ORCAMENTO_INDISPONIVEL", "cancelado") => $"Orçamento {exibicao} está cancelado.",
            ("ORCAMENTO_INDISPONIVEL", "inativo") => $"Orçamento {exibicao} está inativo.",
            ("ORCAMENTO_INDISPONIVEL", "excluido") => $"Orçamento {exibicao} foi excluído no ERP.",
            _ => $"Orçamento {exibicao}: a nuvem recusou a importação ({recusa.Message}).",
        };
    }

    /// <summary>
    /// Os itens do orçamento resolvidos pelo catálogo, na ordem dele: o produto que o caixa não tem ou não vende, o com
    /// variação (o caixa ainda não escolhe a variação, D44) e o de balança que não pede o peso (o vendido pela etiqueta)
    /// ficam de fora, com o aviso (a parcela do desconto no total encolhe na proporção, como o item removido; README ›
    /// decisão 140). O que pede diálogo na inclusão (F3-B74; README › decisão 145: o complemento obrigatório, o lote, o
    /// peso, o combo e, no orçamento vencido, o preço digitado) vai marcado, para a tela abrir o diálogo da leitura normal;
    /// o que pede o preço no orçamento válido entra direto com o preço dele (o orçamento já tem o que o diálogo pediria).
    /// </summary>
    private async Task<(VinculoOrcamento Vinculo, List<ItemDaImportacao> Itens, List<string> DeFora)> MontarImportacaoAsync(
        OrcamentoLocal local, string exibicao, bool vencido, CancellationToken ct)
    {
        var itens = new List<ItemDaImportacao>();
        var deFora = new List<string>();
        var produtos = new Dictionary<Guid, ProdutoVenda?>();
        foreach (var produtoId in local.Itens.Select(i => i.ProdutoId).Distinct())
        {
            produtos[produtoId] = await catalogo.ObterAsync(produtoId, ct);
        }

        // As quantidades do orçamento inteiro, por produto e por grupo de preço (o porProdutoOrcamento/porGrupoOrcamento do
        // rascunho-erp.ts; o combo fora): o preço da regra com elas é o volume que o orçamento tinha (D258).
        var porProduto = new Dictionary<Guid, decimal>();
        var porGrupo = new Dictionary<Guid, decimal>();
        foreach (var item in local.Itens)
        {
            if (produtos[item.ProdutoId] is not { } p || p.Tipo == TipoProduto.Kit)
            {
                continue;
            }

            porProduto[p.Id] = porProduto.GetValueOrDefault(p.Id) + item.Quantidade;
            if (p.Precos?.GrupoAtivo is { } grupo)
            {
                porGrupo[grupo.Id] = porGrupo.GetValueOrDefault(grupo.Id) + item.Quantidade;
            }
        }

        var comDialogo = await ComplementosDisponiveisAsync(ct);
        foreach (var item in local.Itens)
        {
            var produto = produtos[item.ProdutoId];
            var pedePeso = produto is not null && await PedePesoAsync(produto, ct);
            var motivo = produto switch
            {
                null => "não está no catálogo deste caixa",
                { Ativo: false } or { Vendavel: false } => "inativo ou não vendável",
                _ when item.VariacaoId is not null => "com variação",
                { BalancaTipo: not TipoBalancaProduto.NaoUsa } when !pedePeso => "de balança",
                _ => null,
            };
            if (motivo is not null)
            {
                deFora.Add($"{item.Descricao}: {motivo}");
                continue;
            }

            // O combo, montável ou não, vai pelo caminho da leitura normal (o Montar combo só abre com alternativas).
            var pedeDialogo = produto!.EhKit
                || pedePeso
                || await PedeLoteAsync(produto, ct)
                || (comDialogo && produto.GruposComplementos is { Count: > 0 } grupos && grupos.Any(g => g.MinimoEfetivo > 0))
                || (vencido && PedePrecoNoCaixa(produto));
            var grupoDoItem = produto.EhKit ? null : produto.Precos?.GrupoAtivo;
            itens.Add(new ItemDaImportacao(new ProdutoResolvido(produto), new DadosItemOrcamento(
                local.Orcamento.Id, item.Id, item.Quantidade, item.PrecoUnitario, vencido ? 0m : item.DescontoItem, item.ValorTotal,
                MantemPreco: !vencido, porProduto.GetValueOrDefault(produto.Id, item.Quantidade),
                grupoDoItem is null ? null : porGrupo.GetValueOrDefault(grupoDoItem.Id, item.Quantidade)), item.Descricao, pedeDialogo));
        }

        var o = local.Orcamento;
        var vinculo = new VinculoOrcamento(o.Id, exibicao, vencido ? 0m : o.DescontoValor, local.Itens.Sum(i => i.ValorTotal), vencido);
        if (deFora.Count > 0)
        {
            log.LogInformation("Orçamento {Codigo}: {Quantos} item(ns) de fora ({Itens})", exibicao, deFora.Count, string.Join("; ", deFora));
        }

        return (vinculo, itens, deFora);
    }

    /// <summary>O aviso dos itens de fora (a tela junta ao da importação).</summary>
    public static string AvisoItensDeFora(IReadOnlyCollection<string> deFora) =>
        deFora.Count == 0 ? string.Empty : $"Ficaram de fora (inclua pela leitura normal): {string.Join("; ", deFora)}.";
}
