using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Eventos;
using GenesisPDV.Sync.Push;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Servicos;

/// <summary>
/// O crédito dos cascos gravado: o vale (o código, nunca os dígitos) ou, sem ele, o que a tela pede ao supervisor
/// (<see cref="ExigeLiberacao"/>, a ação da liberação, como no desconto dos cascos).
/// </summary>
public sealed record ResultadoCascosEmVale(ResultadoValeAvulso? Vale, string? ExigeLiberacao);

/// <summary>
/// O crédito dos cascos devolvidos em vale (F11 › V destino <c>vale</c>; PDV 10.12; SYNC 9.26; Fase 3, F3-B49; D86 =
/// F3-Q15 (A); README do PDV › decisão 135): com o caixa livre, o cliente devolve cascos que comprou e leva um vale-compra
/// de quantidade × o preço atual do casco (<see cref="CreditoCascos"/>). O teto e a liberação são os do desconto dos cascos
/// (D38): até <c>pdv.desconto_cascos_max_sem_supervisor</c> (R$ 50,00; 0 = sem teto) o operador com
/// <c>pdv.venda.desconto_total</c> emite; acima, ou sem a permissão, o supervisor com ela libera (auditorias <c>criar</c> e
/// <c>liberacao</c> no vale). O resto é o do vale avulso: o cliente acima de <c>pdv.vale_exige_cliente_acima</c>, a validade
/// de <c>pdv.vale_compra_validade_dias</c>, os 4 dígitos com <c>pdv.vale_exige_conferencia</c> e o vale impresso pelo
/// layout do F3-B47 ("VALE-COMPRA"). A devolução, o vale e o <c>vasilhame.movimentado</c> v2 vão num commit
/// (<see cref="RepositorioCaixa.RegistrarCascosEmValeAsync"/>); a nuvem dá a entrada dos vazios e grava o vale do evento.
/// Nada disso existe antes do anúncio da onda R4 (<see cref="RecursoNuvem.ComodatoR4"/>, F3-B53).
/// </summary>
public sealed partial class ServicoVenda
{
    public const string MensagemCascosEmValeIndisponivel = "Crédito dos cascos em vale indisponível neste caixa agora: use \"Só a entrada\" (F3).";

    public const string MensagemCascosEmValeComVenda = "Com a venda em andamento, desconte os cascos na venda (F3); o vale é só com o caixa livre.";

    /// <summary>
    /// O destino <c>vale</c> do F11 › V aparece: o caixa livre (com a venda, o crédito é o desconto na venda), o espelho dos
    /// vales e o recurso da onda R4 (<c>vasilhame.movimentado</c> v2).
    /// </summary>
    public async Task<bool> CascosEmValeDisponivelAsync(CancellationToken ct = default) =>
        vales is not null && !VendaAberta
        && await repositorioCaixa.RecursoDisponivelAsync(RecursoNuvem.ComodatoR4.Tipo, RecursoNuvem.ComodatoR4.Versao, ct);

    /// <summary>O valor do crédito de <paramref name="quantidade"/> cascos pelo preço atual (a tela mostra antes de confirmar).</summary>
    public async Task<decimal> ValorCascosEmValeAsync(Guid produtoVasilhameId, int quantidade, CancellationToken ct = default)
    {
        var casco = await catalogo.ObterAsync(produtoVasilhameId, ct) ?? throw new RegraNegocioException(ServicoCaixa.MensagemVasilhameInvalido);
        return CreditoCascos.Valor(quantidade, PrecoAtualDoCasco(casco, relogio.Agora));
    }

    /// <summary>
    /// Credita os cascos em vale (o resumo da classe) e imprime o vale. Sem a <paramref name="liberacao"/>, o operador sem
    /// a permissão ou o valor acima do teto não gravam nada: o resultado diz o que a tela pede ao supervisor.
    /// </summary>
    /// <param name="clienteId">O cliente buscado no diálogo (opcional até <c>pdv.vale_exige_cliente_acima</c>).</param>
    /// <param name="nomeCliente">O nome do cliente para o vale impresso.</param>
    public async Task<ResultadoCascosEmVale> CreditarCascosEmValeAsync(
        Guid produtoVasilhameId, decimal quantidade, Guid? clienteId, string? nomeCliente, LiberacaoConcedida? liberacao, CancellationToken ct = default)
    {
        if (VendaAberta)
        {
            throw new RegraNegocioException(MensagemCascosEmValeComVenda);
        }

        if (!await CascosEmValeDisponivelAsync(ct))
        {
            throw new RegraNegocioException(MensagemCascosEmValeIndisponivel);
        }

        var aberta = sessao.SessaoCaixa ?? throw new RegraNegocioException(RepositorioCaixa.MensagemSemSessao);
        if (!CreditoCascos.QuantidadeValida(quantidade))
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemQuantidadeCascos);
        }

        if ((await formas.VasilhamesAsync(ct)).All(v => v.Id != produtoVasilhameId))
        {
            throw new RegraNegocioException(ServicoCaixa.MensagemVasilhameInvalido);
        }

        if (liberacao is not null && !liberacao.Supervisor.Tem(PermissoesPdv.DescontoTotal))
        {
            throw new RegraNegocioException($"{liberacao.Supervisor.Nome} não tem a permissão para dar desconto no total (a do crédito dos cascos).");
        }

        var casco = await catalogo.ObterAsync(produtoVasilhameId, ct) ?? throw new RegraNegocioException(ServicoCaixa.MensagemVasilhameInvalido);
        var agora = relogio.Agora;
        var valor = CreditoCascos.Valor((int)quantidade, PrecoAtualDoCasco(casco, agora));
        if (valor <= 0m)
        {
            throw new RegraNegocioException(
                $"Casco {casco.Descricao} sem preço: não é possível dar o crédito em vale — registre só a entrada dos vazios ou procure o gerente.");
        }

        var lojaId = sessao.Identidade?.LojaId ?? aberta.LojaId;
        if (liberacao is null)
        {
            var teto = await configuracoes.ObterDinheiroAsync(
                ChavesConfiguracao.DescontoCascosMaxSemSupervisor, lojaId, ChavesConfiguracao.DescontoCascosMaxSemSupervisorPadrao, ct);
            if (CreditoCascos.PedeSupervisor(valor, Operador.Tem(PermissoesPdv.DescontoTotal), teto))
            {
                return new ResultadoCascosEmVale(null, Operador.Tem(PermissoesPdv.DescontoTotal)
                    ? $"Vale dos cascos de R$ {NumeroBr.Dinheiro(valor)} (sem supervisor: até R$ {NumeroBr.Dinheiro(teto!.Value)})"
                    : $"Vale dos cascos de R$ {NumeroBr.Dinheiro(valor)} (sem permissão de desconto)");
            }
        }

        var exigeCliente = await configuracoes.ObterDinheiroAsync(ChavesConfiguracao.ValeExigeClienteAcima, lojaId, 0m, ct) ?? 0m;
        if (exigeCliente > 0m && valor > exigeCliente && clienteId is null)
        {
            throw new RegraNegocioException(RegrasValeAvulso.Mensagem(RecusaValeAvulso.ClienteObrigatorio));
        }

        var avisos = new List<string>();
        if (await ImprimirCreditoPendenteAsync(null, ct) is { } avisoCredito)
        {
            avisos.Add(avisoCredito);
        }

        var dias = await configuracoes.ObterInteiroAsync(ChavesConfiguracao.ValeCompraValidadeDias, lojaId, ChavesConfiguracao.ValeCompraValidadeDiasPadrao, ct);
        var digitos = await configuracoes.ObterBoolAsync(ChavesConfiguracao.ValeExigeConferencia, lojaId, ct) ? ConferenciaVale.Gerar() : null;
        var novo = new CascosEmValeNovo(aberta.Id, produtoVasilhameId, quantidade, valor, Hoje.AddDays(Math.Max(1, dias)), clienteId, digitos,
            sessao.LojaCodigo, Operador.Id, agora);
        var clienteLocal = await pessoasLocais.EhLocalAsync(clienteId, ct);
        var gravado = await repositorioCaixa.RegistrarCascosEmValeAsync(novo,
            (g, eventoId) => FabricaEventosCaixa.VasilhameMovimentado(g.Movimento, eventoId, clienteLocal, g.Vale, g.Emissao),
            g =>
            {
                var descricao = $"Vale {g.Vale.Codigo} de R$ {NumeroBr.Dinheiro(g.Vale.ValorOriginal)} pelo crédito de {quantidade:0} casco(s) {casco.Descricao}";
                List<RegistroAuditoria> lista =
                [
                    new("criar", Operador.Id, "vales", g.Vale.Id, descricao, liberacao?.Supervisor.Id, LocalizacaoVales, "Crédito dos cascos devolvidos"),
                ];
                if (liberacao is not null)
                {
                    lista.Add(new RegistroAuditoria("liberacao", Operador.Id, "vales", g.Vale.Id, $"{descricao}, liberado por {liberacao.Supervisor.Nome}",
                        liberacao.Supervisor.Id, LocalizacaoVales, liberacao.Motivo));
                }

                return lista;
            },
            ct);
        var vale = gravado.Vale;
        log.LogInformation("Crédito de {Quantidade} casco(s) {Produto} em vale {Vale}: R$ {Valor}, evento {Sequencia}",
            quantidade, produtoVasilhameId, vale.Id, vale.ValorOriginal, gravado.Sequencia);
        var nome = nomeCliente ?? (clienteId is { } id ? (await consultas.ClienteAsync(id, ct))?.Nome : null);
        if (await ImprimirValeAvulsoAsync(vale.Id, vale.Codigo, vale.ValorOriginal, vale.Validade, agora, digitos, nome, ct) is { } avisoVale)
        {
            avisos.Add(avisoVale);
        }

        await sincronizacao.AcordarAsync(ct);
        return new ResultadoCascosEmVale(new ResultadoValeAvulso(vale.Id, vale.Codigo, vale.ValorOriginal, avisos), null);
    }

    /// <summary>O preço atual do casco (D86): o de varejo, ou o da promoção vigente, como o do desconto dos cascos na venda.</summary>
    private static decimal PrecoAtualDoCasco(Core.Produtos.ProdutoVenda casco, DateTimeOffset agora) =>
        MotorPreco.PrecoSemQuantidade(casco, casco.Precos?.PromocaoVigenteEm(agora) == true).Preco;
}
