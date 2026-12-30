using System.Text.Json.Nodes;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Sync.Protocolo;
using F = GenesisPDV.Sync.Protocolo.FormatoProtocolo;

namespace GenesisPDV.Sync.Eventos;

/// <summary>
/// Monta os eventos do outbox (sincronizacao.md 9). Chaves do payload = nomes de tabela, campos = nomes de coluna;
/// linhas de movimento não levam <c>criado_em</c>/<c>atualizado_em</c>/<c>excluido_em</c>/<c>versao</c> nem as colunas
/// que só a nuvem preenche (9.1). O formato é o do contrato zod (<c>packages/shared/src/sync/eventos.ts</c>): cada linha
/// leva <b>todas</b> as chaves do contrato, nulas quando o PDV ainda não tem o dado (fiscal na 1D, comanda), e o
/// <c>ContratosEventosTests</c> confere o payload contra a fixture que o Vitest passa pelo zod.
/// </summary>
public static class FabricaEventos
{
    public const int VersaoSchemaVenda = 1;

    /// <summary>
    /// <c>venda.finalizada</c> v2 (onda da R3, SYNC 17.5; F3-B14 na nuvem, F3-B15 no caixa): a v1 com a
    /// <c>componentes_estoque</c> na linha do complemento. É também o recurso que libera o diálogo dos complementos
    /// (<c>RecursoDisponivel("venda.finalizada", 2)</c>).
    /// </summary>
    public const int VersaoVendaFinalizadaComplementos = 2;

    /// <summary>
    /// <c>venda.finalizada</c> v3 (onda da R4, SYNC 17.5; F3-B39 na nuvem, F3-B40 no caixa): o schema da v2 com o comodato
    /// (<c>vasilhames[].emprestados &gt; 0</c>, com a pessoa). É também o recurso que libera o "Emprestar cascos"
    /// (<c>RecursoDisponivel("venda.finalizada", 3)</c>). Anunciada em <c>versoes_schema</c> desde o F3-B53 (release R4, PDV
    /// 0.15.0); diante de uma API anterior, o caixa grava a v2 (ou a v1), como antes.
    /// </summary>
    public const int VersaoVendaFinalizadaComodato = 3;

    /// <summary>As versões do <c>venda.finalizada</c> que o caixa sabe montar (a escolha é a maior comum anunciada, F3-B4).</summary>
    public static readonly IReadOnlyCollection<int> VersoesVendaFinalizada =
        [VersaoSchemaVenda, VersaoVendaFinalizadaComplementos, VersaoVendaFinalizadaComodato];

    /// <param name="versao">
    /// A versão a gravar (<c>GravadorOutbox.VersaoParaGravar</c> com <see cref="VersoesVendaFinalizada"/>). A v1 leva os
    /// complementos sem a <c>componentes_estoque</c> (a nuvem os grava sem baixa nem custo, como antes): é o caso da venda
    /// montada com o recurso e finalizada depois de um handshake que não anuncia mais a v2.
    /// </param>
    /// <param name="clienteLocal">
    /// O <c>cliente_id</c> é do cadastro rápido deste caixa (<c>pessoas_locais</c>, F3-B38): o envelope declara a pessoa
    /// como dependência, além da sessão (SYNC 8.5).
    /// </param>
    public static EventoParaOutbox VendaFinalizada(Venda venda, Guid eventoId, int versao = VersaoSchemaVenda, bool clienteLocal = false)
    {
        ArgumentNullException.ThrowIfNull(venda);
        if (venda.Status != StatusVenda.Finalizada || venda.FinalizadaEm is null)
        {
            throw new InvalidOperationException("venda.finalizada exige venda finalizada.");
        }

        if (!VersoesVendaFinalizada.Contains(versao))
        {
            throw new ArgumentOutOfRangeException(nameof(versao), versao, "Versão do venda.finalizada que o caixa não monta.");
        }

        if (versao < VersaoVendaFinalizadaComodato && venda.TotalEmprestados > 0)
        {
            // A nuvem recusaria pela versão (F3-B39), e a v1/v2 não pode mandá-los como devolvidos: o serviço confere a
            // versão antes de concluir (a venda volta aos itens para cobrar os cascos).
            throw new InvalidOperationException("Cascos emprestados (comodato) só sobem no venda.finalizada v3.");
        }

        if (versao < VersaoVendaFinalizadaComodato && venda.PagamentosEmVale.Any())
        {
            // F3-B46 (SYNC 14.4): na v3 a nuvem exige o `vale_id` do pagamento em vale e recusa o `vale_id` fora dele; a
            // v1/v2 não leva o vale (ele não baixaria). O serviço confere a versão antes de concluir.
            throw new InvalidOperationException("Pagamento em vale só sobe no venda.finalizada v3.");
        }

        if (versao < VersaoVendaFinalizadaComodato && venda.Pagamentos.Any(p => p.Ativo && p.TipoForma == RegrasFormaPagamento.TipoBaixaInterna))
        {
            // F3-B52: só a venda que nasce na v3 vira BAIXA_INTERNA no estoque da nuvem (F3-B51); na v1/v2 a avaria entraria
            // como venda. O serviço confere a versão antes de concluir.
            throw new InvalidOperationException("Baixa interna só sobe no venda.finalizada v3.");
        }

        return Montar("venda.finalizada", venda, eventoId, venda.FinalizadaEm.Value, venda.OperadorId, versao, clienteLocal);
    }

    /// <summary>
    /// <c>venda.cancelada</c> v1 forma B (SYNC 9.9 B): a venda em andamento cancelada, documento completo. A finalizada
    /// cancelada sai pela forma A (<see cref="VendaCanceladaFinalizada"/>): o documento dela já subiu.
    /// </summary>
    /// <param name="clienteLocal">O cliente é do cadastro rápido deste caixa: a pessoa entra nas dependências (F3-B38).</param>
    public static EventoParaOutbox VendaCancelada(Venda venda, Guid eventoId, bool clienteLocal = false)
    {
        ArgumentNullException.ThrowIfNull(venda);
        if (venda.Status != StatusVenda.Cancelada || venda.CanceladaEm is null || venda.FinalizadaEm is not null)
        {
            throw new InvalidOperationException("venda.cancelada forma B exige venda em andamento cancelada.");
        }

        return Montar("venda.cancelada", venda, eventoId, venda.CanceladaEm.Value, venda.CanceladaPorId ?? venda.OperadorId, clienteLocal: clienteLocal);
    }

    /// <summary>
    /// <c>venda.cancelada</c> v1 forma A (SYNC 9.9 A; PDV 13.3; Fase 1C, bloco C11b): a venda finalizada cancelada na
    /// sessão aberta. Só as colunas de cancelamento da venda, o estorno de cada pagamento (<c>estornado</c> + o campo de
    /// payload <c>estorno</c>) e as linhas <c>estorno_venda</c> da sessão do cancelamento (uma por forma); TEF é da Fase
    /// 6 (<c>transacoes_tef</c> vazio). O agregado é a venda; depende dela (o <c>venda.finalizada</c> retido retém o
    /// cancelamento) e da sessão do cancelamento (SYNC 8.5). Quem executou é quem cancelou; o gerente que liberou vai em
    /// <c>cancelamento_autorizado_por_id</c> e no <c>autorizado_por_id</c> de cada estorno.
    /// </summary>
    public static EventoParaOutbox VendaCanceladaFinalizada(
        Venda venda, CancelamentoFinalizada cancelamento, IReadOnlyList<MovimentoCaixaRegistro> estornos, Guid eventoId)
    {
        ArgumentNullException.ThrowIfNull(venda);
        ArgumentNullException.ThrowIfNull(cancelamento);
        ArgumentNullException.ThrowIfNull(estornos);
        if (venda is not { Status: StatusVenda.Cancelada, FinalizadaEm: not null, CanceladaEm: { } canceladaEm, CanceladaPorId: { } canceladaPor }
            || string.IsNullOrWhiteSpace(venda.MotivoCancelamento))
        {
            throw new InvalidOperationException("venda.cancelada forma A exige a venda finalizada cancelada, com quem, quando e o motivo.");
        }

        var sessao = cancelamento.SessaoCaixaCancelamentoId;
        // Os mesmos refinamentos do payloadVendaCanceladaFinalizadaSchema: estorno_venda só (e sempre) com estorno
        // efetivado, todos da sessão do cancelamento e com a forma; o PDV não monta o que a nuvem recusaria.
        var efetivados = cancelamento.Estornos.Any(e => EstornoPagamento.GeraMovimento(e.Estorno));
        if (efetivados != (estornos.Count > 0)
            || estornos.Any(m => m.Tipo != TipoMovimentoCaixa.EstornoVenda || m.SessaoCaixaId != sessao || m.FormaPagamentoId is null))
        {
            throw new InvalidOperationException("venda.cancelada forma A: estorno_venda só com estorno efetivado, na sessão do cancelamento e com a forma.");
        }

        var pagamentos = new JsonArray();
        foreach (var e in cancelamento.Estornos)
        {
            pagamentos.Add(new JsonObject
            {
                ["id"] = F.Uuid(e.PagamentoVendaId),
                ["status"] = StatusPagamento.Estornado,
                ["estorno"] = e.Estorno,
            });
        }

        var movimentos = new JsonArray();
        foreach (var m in estornos)
        {
            movimentos.Add(FabricaEventosCaixa.Movimento(m));
        }

        var payload = new JsonObject
        {
            ["vendas"] = new JsonObject
            {
                ["id"] = F.Uuid(venda.Id),
                ["status"] = StatusVenda.Cancelada,
                ["status_fiscal"] = venda.StatusFiscal,
                ["cancelada_em"] = F.DataHora(canceladaEm),
                ["cancelada_por_id"] = F.Uuid(canceladaPor),
                ["cancelamento_autorizado_por_id"] = F.Uuid(venda.CancelamentoAutorizadoPorId),
                ["motivo_cancelamento"] = venda.MotivoCancelamento,
                ["cancelamento_origem"] = venda.CancelamentoOrigem ?? "pdv",
            },
            ["sessao_caixa_cancelamento_id"] = F.Uuid(sessao),
            ["pagamentos_venda"] = pagamentos,
            ["movimentos_caixa"] = movimentos,
            ["transacoes_tef"] = new JsonArray(),
        };
        var jcs = Jcs.Serializar(payload);
        return new EventoParaOutbox(eventoId, "venda.cancelada", VersaoSchemaVenda, "venda", venda.Id, canceladaEm, jcs, Jcs.Sha256Hex(jcs))
        {
            UsuarioId = canceladaPor,
            SessaoCaixaId = sessao,
            Dependencias = [new DependenciaOutbox("venda", venda.Id), DependenciaOutbox.Sessao(sessao)],
        };
    }

    /// <summary>
    /// <c>alerta.cadastro</c> v1 (SYNC 9.24; agregado <c>produto</c>): o caixa avisa o ERP de um produto com cadastro que
    /// atrapalha a venda. A nuvem mantém um alerta aberto por produto e tipo (o aviso repetido só junta a loja). Desde o
    /// F3-B21 o caixa gera o <c>unidade_nao_fracionavel_balanca</c> (a etiqueta de balança de um produto sem unidade
    /// fracionável, PDV 10.6); o <c>detalhes</c> é livre no contrato.
    /// </summary>
    public static EventoParaOutbox AlertaCadastro(
        string tipoAlerta, Guid produtoId, Guid? variacaoId, string descricao, JsonObject? detalhes, Guid eventoId,
        DateTimeOffset ocorridoEm, Guid usuarioId, Guid? sessaoCaixaId = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(tipoAlerta);
        ArgumentException.ThrowIfNullOrWhiteSpace(descricao);
        var payload = new JsonObject
        {
            ["tipo_alerta"] = tipoAlerta,
            ["produto_id"] = F.Uuid(produtoId),
            ["variacao_id"] = F.Uuid(variacaoId),
            ["descricao"] = descricao.Length > 500 ? descricao[..500] : descricao,
            ["detalhes"] = detalhes ?? new JsonObject(),
        };
        var jcs = Jcs.Serializar(payload);
        return new EventoParaOutbox(eventoId, "alerta.cadastro", 1, "produto", produtoId, ocorridoEm, jcs, Jcs.Sha256Hex(jcs))
        {
            UsuarioId = usuarioId,
            SessaoCaixaId = sessaoCaixaId,
        };
    }

    /// <summary>
    /// <c>orcamento.criado_no_caixa</c> v1 (SYNC 9.19; PDV 24.2; F3-B73; README › decisão 144): o "Salvar como orçamento" do
    /// F9, gravado no mesmo commit da linha local do orçamento e do encerramento da venda sem venda. Agregado
    /// <c>orcamento</c> com o id do caixa; o payload é a linha de <c>orcamentos</c> (aberto, <c>origem = 'pdv'</c>) e as de
    /// <c>itens_orcamento</c>, com todas as chaves do contrato. Depende do cliente do cadastro rápido deste caixa
    /// (<paramref name="clienteLocal"/>), como a venda; não depende da sessão (a nuvem grava o orçamento sem ela). Quem
    /// executou é o operador; a nuvem devolve o <c>codigo</c> no resultado.
    /// </summary>
    public static EventoParaOutbox OrcamentoCriadoNoCaixa(
        NovoOrcamento orcamento, Guid eventoId, Guid usuarioId, DateTimeOffset ocorridoEm, Guid? sessaoCaixaId = null, bool clienteLocal = false)
    {
        ArgumentNullException.ThrowIfNull(orcamento);
        if (orcamento.Itens.Count == 0)
        {
            throw new InvalidOperationException("orcamento.criado_no_caixa exige ao menos um item.");
        }

        var itens = new JsonArray();
        foreach (var i in orcamento.Itens)
        {
            itens.Add(new JsonObject
            {
                ["id"] = F.Uuid(i.Id),
                ["orcamento_id"] = F.Uuid(orcamento.Id),
                ["sequencia"] = i.Sequencia,
                ["produto_id"] = F.Uuid(i.ProdutoId),
                ["variacao_id"] = null,
                ["descricao"] = i.Descricao,
                ["unidade"] = i.Unidade,
                ["quantidade"] = F.Quantidade(i.Quantidade),
                ["preco_unitario"] = F.Preco(i.PrecoUnitario),
                ["desconto_item"] = F.Dinheiro(i.DescontoItem),
                ["valor_total"] = F.Dinheiro(i.ValorTotal),
                ["observacao"] = null,
            });
        }

        var payload = new JsonObject
        {
            ["orcamentos"] = new JsonObject
            {
                ["id"] = F.Uuid(orcamento.Id),
                ["loja_id"] = F.Uuid(orcamento.LojaId),
                ["pessoa_id"] = F.Uuid(orcamento.PessoaId),
                ["nome"] = orcamento.Nome,
                ["email"] = orcamento.Email,
                ["telefone"] = orcamento.Telefone,
                ["data"] = F.Data(orcamento.Data),
                ["dias_validade"] = (int)orcamento.DiasValidade,
                ["ativo"] = true,
                ["status"] = "aberto",
                ["vendedor_id"] = F.Uuid(orcamento.VendedorId),
                ["desconto_tipo"] = orcamento.DescontoTipo,
                ["desconto_valor"] = F.Dinheiro(orcamento.DescontoValor),
                ["desconto_pct"] = orcamento.DescontoPct is { } pct ? F.Percentual(pct) : null,
                ["subtotal_bruto"] = F.Dinheiro(orcamento.SubtotalBruto),
                ["total"] = F.Dinheiro(orcamento.Total),
                ["condicoes_pagamento"] = orcamento.CondicoesPagamento,
                ["observacoes"] = orcamento.Observacoes,
                ["origem"] = "pdv",
                ["origem_terminal_id"] = F.Uuid(orcamento.OrigemTerminalId),
            },
            ["itens_orcamento"] = itens,
        };
        var jcs = Jcs.Serializar(payload);
        return new EventoParaOutbox(eventoId, "orcamento.criado_no_caixa", 1, "orcamento", orcamento.Id, ocorridoEm, jcs, Jcs.Sha256Hex(jcs))
        {
            UsuarioId = usuarioId,
            SessaoCaixaId = sessaoCaixaId,
            Dependencias = clienteLocal && orcamento.PessoaId is { } pessoa ? [DependenciaOutbox.Pessoa(pessoa)] : [],
        };
    }

    /// <summary>
    /// <c>orcamento.convertido</c> v1 (SYNC 9.19; PDV 24.1; F3-B63): a venda finalizada que importou o orçamento, gravado no
    /// mesmo commit do <c>venda.finalizada</c> e logo depois dele na fila (a sequência seguinte). Agregado <c>orcamento</c>;
    /// depende da venda (a nuvem aplica a conversão só com a venda gravada). Quem executou é o operador da venda.
    /// </summary>
    public static EventoParaOutbox OrcamentoConvertido(Venda venda, Guid eventoId)
    {
        ArgumentNullException.ThrowIfNull(venda);
        if (venda.Status != StatusVenda.Finalizada || venda.FinalizadaEm is not { } finalizadaEm || venda.OrcamentoId is not { } orcamentoId)
        {
            throw new InvalidOperationException("orcamento.convertido exige a venda finalizada com o orçamento importado.");
        }

        var payload = new JsonObject
        {
            ["orcamento_id"] = F.Uuid(orcamentoId),
            ["venda_id"] = F.Uuid(venda.Id),
            ["convertido_em"] = F.DataHora(finalizadaEm),
        };
        var jcs = Jcs.Serializar(payload);
        return new EventoParaOutbox(eventoId, "orcamento.convertido", 1, "orcamento", orcamentoId, finalizadaEm, jcs, Jcs.Sha256Hex(jcs))
        {
            UsuarioId = venda.OperadorId,
            SessaoCaixaId = venda.SessaoCaixaId,
            Dependencias = [new DependenciaOutbox("venda", venda.Id)],
        };
    }

    /// <summary>
    /// <c>pessoa.criada_no_caixa</c> v1 (SYNC 9.18; PDV 14.3; F3-B38): o cadastro rápido do caixa, agregado <c>pessoa</c>
    /// com o id local, gravado no mesmo commit da linha de <c>pessoas_locais</c>. O payload é a linha (o <c>endereco</c>
    /// guardado em JSON vira o objeto), mais o <c>nascimento</c> e a categoria <c>cliente</c> fora dela, como no contrato.
    /// Quem executou é quem cadastrou; não depende de nada (a sessão vai só no contexto: o caixa cadastra mesmo sem venda
    /// gravada).
    /// </summary>
    public static EventoParaOutbox PessoaCriadaNoCaixa(PessoaLocalRegistro pessoa, Guid eventoId, Guid? sessaoCaixaId = null)
    {
        ArgumentNullException.ThrowIfNull(pessoa);
        var payload = new JsonObject
        {
            ["pessoas_locais"] = new JsonObject
            {
                ["id"] = F.Uuid(pessoa.Id),
                ["tipo"] = pessoa.Tipo,
                ["nome"] = pessoa.Nome,
                ["cpf_cnpj"] = pessoa.CpfCnpj,
                ["ddd"] = pessoa.Ddd,
                ["telefone"] = pessoa.Telefone,
                ["email"] = pessoa.Email,
                ["endereco"] = pessoa.Endereco is { } endereco ? JsonNode.Parse(endereco) : null,
                ["criado_em"] = F.DataHora(pessoa.CriadoEm),
                ["criado_por_id"] = F.Uuid(pessoa.CriadoPorId),
            },
            ["nascimento"] = F.Data(pessoa.Nascimento),
            ["categoria"] = "cliente",
        };
        var jcs = Jcs.Serializar(payload);
        return new EventoParaOutbox(eventoId, "pessoa.criada_no_caixa", 1, "pessoa", pessoa.Id, pessoa.CriadoEm, jcs, Jcs.Sha256Hex(jcs))
        {
            UsuarioId = pessoa.CriadoPorId,
            SessaoCaixaId = sessaoCaixaId,
        };
    }

    /// <summary>
    /// O objeto <c>endereco</c> do <c>pessoa.criada_no_caixa</c> (SYNC 9.18), em JSON para a coluna
    /// <c>pessoas_locais.endereco</c>: todas as chaves do contrato, nulas quando o caixa não tem o dado (a referência).
    /// </summary>
    public static string EnderecoPessoaLocal(
        string cep, string logradouro, string numero, string? complemento, string bairro, int municipioIbge, string uf, string? referencia = null) =>
        new JsonObject
        {
            ["cep"] = cep,
            ["logradouro"] = logradouro,
            ["numero"] = numero,
            ["complemento"] = complemento,
            ["bairro"] = bairro,
            ["municipio_ibge"] = municipioIbge,
            ["uf"] = uf,
            ["referencia"] = referencia,
        }.ToJsonString();

    /// <summary>
    /// Envelope da venda (SYNC 7.3, 8.5): quem executou (o operador; no cancelamento, quem cancelou), a sessão no contexto
    /// e a dependência dela (a venda da sessão retida espera o <c>caixa.aberto</c>) e, com o cliente do cadastro rápido
    /// deste caixa, a dele (a venda espera o <c>pessoa.criada_no_caixa</c>; F3-B38).
    /// </summary>
    private static EventoParaOutbox Montar(
        string tipo, Venda venda, Guid eventoId, DateTimeOffset ocorridoEm, Guid usuarioId, int versao = VersaoSchemaVenda, bool clienteLocal = false)
    {
        var payload = PayloadVenda(venda, versao);
        var jcs = Jcs.Serializar(payload);
        List<DependenciaOutbox> dependencias = venda.SessaoCaixaId is { } sessao ? [DependenciaOutbox.Sessao(sessao)] : [];
        if (clienteLocal && venda.ClienteId is { } cliente)
        {
            dependencias.Add(DependenciaOutbox.Pessoa(cliente));
        }

        return new EventoParaOutbox(eventoId, tipo, versao, "venda", venda.Id, ocorridoEm, jcs, Jcs.Sha256Hex(jcs))
        {
            UsuarioId = usuarioId,
            SessaoCaixaId = venda.SessaoCaixaId,
            Dependencias = dependencias,
        };
    }

    /// <param name="versao">
    /// 1: o documento da v1 (também o do <c>venda.cancelada</c> forma B); 2: com a <c>componentes_estoque</c> em cada
    /// linha de <c>itens_venda_complementos</c> (só payload; SYNC 9.7); 3: o da v2 com os <c>emprestados</c> do comodato.
    /// </param>
    public static JsonObject PayloadVenda(Venda v, int versao = VersaoSchemaVenda)
    {
        var itens = new JsonArray();
        foreach (var i in v.Itens)
        {
            itens.Add(new JsonObject
            {
                ["id"] = F.Uuid(i.Id),
                ["venda_id"] = F.Uuid(v.Id),
                ["sequencia"] = i.Sequencia,
                ["produto_id"] = F.Uuid(i.ProdutoId),
                ["variacao_id"] = null,
                ["codigo_lido"] = i.CodigoLido,
                ["codigo_barras_id"] = F.Uuid(i.CodigoBarrasId),
                ["origem_entrada"] = i.OrigemEntrada,
                ["peso_digitado"] = i.PesoDigitado,
                ["descricao"] = i.Descricao,
                ["unidade"] = i.Unidade,
                ["quantidade"] = F.Quantidade(i.Quantidade),
                ["preco_tabela"] = F.Preco(i.PrecoTabela),
                ["preco_unitario"] = F.Preco(i.PrecoUnitario),
                ["origem_preco"] = i.OrigemPreco,
                ["grupo_preco_quantidade_id"] = F.Uuid(i.GrupoPrecoQuantidadeId),
                ["quantidade_referencia_preco"] = i.QuantidadeReferenciaPreco is { } qr ? F.Quantidade(qr) : null,
                ["valor_bruto"] = F.Dinheiro(i.ValorBruto),
                ["desconto_item"] = F.Dinheiro(i.DescontoItem),
                ["desconto_promocao"] = F.Dinheiro(i.DescontoPromocao),
                ["promocao_id"] = F.Uuid(i.PromocaoId),
                ["desconto_rateado"] = F.Dinheiro(i.DescontoRateado),
                ["acrescimo_rateado"] = F.Dinheiro(i.AcrescimoRateado),
                ["frete_rateado"] = F.Dinheiro(i.FreteRateado),
                ["valor_liquido"] = F.Dinheiro(i.ValorLiquido),
                ["kit_grupo_id"] = F.Uuid(i.Kit?.GrupoId),
                ["kit_produto_id"] = F.Uuid(i.Kit?.ProdutoId),
                ["kit_descricao"] = i.Kit?.Descricao,
                ["kit_quantidade"] = i.Kit is { } kq ? F.Quantidade(kq.Quantidade) : null,
                ["kit_preco_unitario"] = i.Kit is { } kp ? F.Preco(kp.PrecoUnitario) : null,
                ["kit_componente_id"] = F.Uuid(i.Kit?.ComponenteId),
                ["kit_alternativa_id"] = F.Uuid(i.Kit?.AlternativaId),
                ["kit_acrescimo"] = F.Preco(i.Kit?.Acrescimo ?? 0m),
                ["vasilhame_item_origem_id"] = F.Uuid(i.VasilhameItemOrigemId),

                // Lote (PDV 10.8; F3-B20): o da lista com o id e a validade, o digitado fora dela só com o texto (a nuvem o
                // procura pelo código, D76), nulos sem lote. A comanda (PDV-3) ainda sem dado. O vendedor do item é
                // o da venda (PDV 15; F3-B28: o caixa não tem vendedor por item, que é da comanda): a nuvem calcula a
                // comissão pelo dele e anula o que não vale.
                ["lote_id"] = F.Uuid(i.Lote?.Id),
                ["lote"] = i.Lote?.Codigo,
                ["validade_lote"] = F.Data(i.Lote?.Validade),
                ["item_comanda_id"] = null,
                // Só a linha do orçamento que a venda leva tem o vínculo (F3-B63): a de um orçamento tirado da venda fica
                // cancelada e sem ele, mesmo com outro orçamento importado depois.
                ["item_orcamento_id"] = F.Uuid(i.Orcamento is { } doOrcamento && doOrcamento.OrcamentoId == v.OrcamentoId
                    ? doOrcamento.ItemOrcamentoId
                    : null),
                ["vendedor_id"] = F.Uuid(v.VendedorId),

                // Snapshot fiscal (modelo 3.11.3, schema_fiscal 2): chega com a NFC-e (1D); a loja não fiscal manda nulo.
                ["cfop"] = null,
                ["ncm"] = null,
                ["fiscal_snapshot"] = null,
                ["v_ibs"] = null,
                ["v_cbs"] = null,
                ["v_is"] = null,
                ["v_fcp"] = null,
                ["v_icms_st_ret"] = null,
                ["v_fcp_st_ret"] = null,
                ["cancelado"] = i.Cancelado,
                ["cancelado_em"] = F.DataHora(i.CanceladoEm),
                ["cancelado_por_id"] = F.Uuid(i.CanceladoPorId),
                ["autorizado_por_id"] = F.Uuid(i.AutorizadoPorId),
                ["motivo_cancelamento"] = i.MotivoCancelamento,
                ["incluido_em"] = F.DataHora(i.IncluidoEm),

                // Só payload (sincronizacao.md 9.7): os insumos da ficha técnica do produzido (D17), já multiplicados e com
                // a perda; vazio para os demais, inclusive os itens de combo — cada componente já é um item.
                ["componentes_estoque"] = ComponentesEstoque(v, i),
            });
        }

        var pagamentos = new JsonArray();
        foreach (var p in v.Pagamentos)
        {
            pagamentos.Add(new JsonObject
            {
                ["id"] = F.Uuid(p.Id),
                ["venda_id"] = F.Uuid(v.Id),
                ["sequencia"] = p.Sequencia,
                ["forma_pagamento_id"] = F.Uuid(p.FormaPagamentoId),
                ["descricao_forma"] = p.DescricaoForma,
                ["meio_pagamento_fiscal"] = p.MeioPagamentoFiscal,
                ["tipo_forma"] = p.TipoForma,
                ["valor"] = F.Dinheiro(p.Valor),
                ["valor_recebido"] = p.ValorRecebido is { } r ? F.Dinheiro(r) : null,
                ["troco"] = F.Dinheiro(p.Troco),
                ["valor_taxa_servico"] = F.Dinheiro(0m),
                ["parcelas"] = p.Parcelas,
                ["status"] = p.Status,
                ["lanca_quitada"] = p.LancaQuitada,
                ["taxa_pct"] = F.Percentual(p.TaxaPct),
                ["indicador_pagamento"] = (int)p.IndicadorPagamento,
                ["data_pagamento"] = F.Data(p.DataPagamento),

                // POS (16.5: tpIntegra 2, bandeira, NSU, autorização; O9c), a cobrança do PIX estático/manual (16.7) e o
                // supervisor que liberou a forma (C11a). Cliente da forma (crediário), CNPJ do pagamento, credenciadora e TEF
                // chegam com cada forma (PDV-2, Fase 6); o vale-troca da loja, desde o F3-B46 (só na v3, conferido acima).
                ["pessoa_id"] = null,
                ["cnpj_pagamento"] = null,
                ["uf_pagamento"] = null,
                ["tipo_integracao"] = p.Detalhe.TipoIntegracao is { } ti ? (int)ti : null,
                ["bandeira"] = p.Detalhe.Bandeira,
                ["bandeira_nome"] = p.Detalhe.BandeiraNome,
                ["adquirente"] = null,
                ["cnpj_credenciadora"] = null,
                ["nsu"] = p.Detalhe.Nsu,
                ["autorizacao"] = p.Detalhe.Autorizacao,
                ["cartao_mascarado"] = null,
                ["cnpj_beneficiario"] = null,
                ["id_terminal_pagamento"] = null,
                ["tef_transacao_id"] = null,
                ["pix_cobranca_id"] = F.Uuid(p.Detalhe.PixCobrancaId),
                // Também o pagamento em vale removido (Del, cancelado): a v1/v2 (e o venda.cancelada v1) não leva vale.
                ["vale_id"] = versao >= VersaoVendaFinalizadaComodato ? F.Uuid(p.ValeId) : null,
                ["autorizado_por_id"] = F.Uuid(p.Detalhe.AutorizadoPorId),
                ["transferido_de_id"] = null,
            });
        }

        return new JsonObject
        {
            ["vendas"] = new JsonObject
            {
                ["id"] = F.Uuid(v.Id),
                ["numero"] = v.Numero,
                ["numero_exibicao"] = v.NumeroExibicao,
                ["loja_id"] = F.Uuid(v.LojaId),
                ["caixa_id"] = F.Uuid(v.CaixaId),
                ["numero_caixa"] = v.NumeroCaixa,
                ["terminal_id"] = F.Uuid(v.TerminalId),
                ["sessao_caixa_id"] = F.Uuid(v.SessaoCaixaId),
                ["tipo"] = v.Tipo,
                ["canal"] = v.Canal,
                ["modo"] = v.Modo,
                ["id_externo"] = null,
                ["status"] = v.Status,
                ["status_fiscal"] = v.StatusFiscal,
                ["devolucao"] = "nenhuma",
                ["dia_operacional"] = F.Data(v.DiaOperacional),
                ["operador_id"] = F.Uuid(v.OperadorId),
                ["vendedor_id"] = F.Uuid(v.VendedorId),
                ["cliente_id"] = F.Uuid(v.ClienteId),
                ["cpf_cnpj_nota"] = v.CpfCnpjNota,
                ["nome_nota"] = v.NomeNota,
                ["tipo_preco"] = v.TipoPreco,
                ["orcamento_id"] = F.Uuid(v.OrcamentoId),
                ["comanda_id"] = null,
                ["pedido_id"] = null,
                ["qtd_itens"] = v.QtdItens,
                ["subtotal_bruto"] = F.Dinheiro(v.SubtotalBruto),
                ["desconto_itens"] = F.Dinheiro(v.DescontoItens),
                ["desconto_total"] = F.Dinheiro(v.DescontoTotal),
                ["desconto_total_pct"] = v.DescontoTotalPctDocumento is { } pct ? F.Percentual(pct) : null,
                ["desconto_total_origem"] = v.DescontoTotalOrigem,
                ["acrescimo_total"] = F.Dinheiro(v.AcrescimoTotal),
                ["taxa_servico"] = F.Dinheiro(v.TaxaServico),
                ["taxa_entrega"] = F.Dinheiro(v.TaxaEntrega),
                ["valor_frete"] = F.Dinheiro(v.ValorFrete),
                ["total"] = F.Dinheiro(v.Total),
                ["troco"] = F.Dinheiro(v.Troco),
                ["endereco_entrega"] = null,
                ["observacao"] = v.Observacao,
                ["iniciada_em"] = F.DataHora(v.IniciadaEm),
                ["finalizada_em"] = F.DataHora(v.FinalizadaEm),
                ["cancelada_em"] = F.DataHora(v.CanceladaEm),
                ["cancelada_por_id"] = F.Uuid(v.CanceladaPorId),
                ["cancelamento_autorizado_por_id"] = F.Uuid(v.CancelamentoAutorizadoPorId),
                ["motivo_cancelamento"] = v.MotivoCancelamento,
                ["cancelamento_origem"] = v.CancelamentoOrigem,
                ["idade_confirmada_por_id"] = F.Uuid(v.IdadeConfirmadaPorId),
                ["idade_confirmada_em"] = F.DataHora(v.IdadeConfirmadaEm),
                ["evento_finalizacao_id"] = F.Uuid(v.EventoFinalizacaoId),
            },
            ["itens_venda"] = itens,
            ["itens_venda_complementos"] = Complementos(v, versao),
            ["pagamentos_venda"] = pagamentos,
            ["parcelas_venda"] = new JsonArray(),
            ["transacoes_tef"] = new JsonArray(),
            ["cobrancas_pix"] = CobrancasPix(v),
            ["liberacoes"] = Liberacoes(v),
            ["vasilhames"] = Vasilhames(v, versao),

            // NF-e para PJ contribuinte (PDV 14.4) é da 1D.
            ["nfe_solicitada"] = false,
            ["nfe_pendente_erp"] = false,
        };
    }

    /// <summary>
    /// Bloco <c>liberacoes</c> (só payload, sincronizacao.md 9.7): as liberações de supervisor usadas na venda, ligadas
    /// ao item (ou à venda toda). Também sobem na auditoria; aqui contam no <c>qtd_liberacoes</c> do fechamento.
    /// </summary>
    private static JsonArray Liberacoes(Venda v)
    {
        var lista = new JsonArray();
        foreach (var l in v.Liberacoes)
        {
            lista.Add(new JsonObject
            {
                ["acao"] = l.Acao,
                ["item_venda_id"] = F.Uuid(l.ItemVendaId),
                ["valor_pct"] = l.ValorPct is { } pct ? F.Percentual(pct) : null,
                ["autorizado_por_id"] = F.Uuid(l.AutorizadoPorId),
                ["motivo"] = l.Motivo,
                ["ocorrido_em"] = F.DataHora(l.OcorridoEm),
            });
        }

        return lista;
    }

    /// <summary>
    /// <c>itens_venda_complementos</c> (MD 3.11.3; F3-B15): os complementos de cada item, também os do item cancelado (o
    /// documento leva a linha cancelada e a nuvem não baixa nada dela). Na v2, a <c>componentes_estoque</c> da linha
    /// (<see cref="Venda.ComponentesEstoque(ItemVenda, ComplementoItem)"/>); na v1, sem a chave.
    /// </summary>
    private static JsonArray Complementos(Venda v, int versao)
    {
        var lista = new JsonArray();
        foreach (var i in v.Itens.OrderBy(i => i.Sequencia))
        {
            foreach (var c in i.Complementos)
            {
                var linha = new JsonObject
                {
                    ["id"] = F.Uuid(c.Id),
                    ["item_venda_id"] = F.Uuid(i.Id),
                    ["complemento_id"] = F.Uuid(c.ComplementoId),
                    ["grupo_nome"] = c.GrupoNome,
                    ["descricao"] = c.Descricao,
                    ["quantidade"] = F.Quantidade(c.Quantidade),
                    ["preco_adicional"] = F.Preco(c.PrecoAdicional),
                };
                if (versao >= VersaoVendaFinalizadaComplementos)
                {
                    linha["componentes_estoque"] = Lista(v.ComponentesEstoque(i, c));
                }

                lista.Add(linha);
            }
        }

        return lista;
    }

    /// <summary><c>componentes_estoque</c> do item (sincronizacao.md 9.7): a ficha técnica do produzido (D17 do dono).</summary>
    private static JsonArray ComponentesEstoque(Venda v, ItemVenda i) => Lista(v.ComponentesEstoque(i));

    private static JsonArray Lista(IReadOnlyList<Core.Produtos.ComponenteBaixa> componentes)
    {
        var lista = new JsonArray();
        foreach (var c in componentes)
        {
            lista.Add(new JsonObject
            {
                ["produto_id"] = F.Uuid(c.ProdutoId),
                ["variacao_id"] = F.Uuid(c.VariacaoId),
                ["quantidade"] = F.Quantidade(c.Quantidade),
                ["origem"] = "ficha_tecnica",
            });
        }

        return lista;
    }

    /// <summary>
    /// <c>cobrancas_pix</c> (MD 3.11.6): o PIX estático/manual da venda (16.7), já pago, com o QR (ou vazio na
    /// confirmação sem chave), o nome de quem pagou e o horário do app do banco. A do pagamento removido vai cancelada.
    /// </summary>
    private static JsonArray CobrancasPix(Venda v)
    {
        var lista = new JsonArray();
        foreach (var c in v.CobrancasPix)
        {
            lista.Add(new JsonObject
            {
                ["id"] = F.Uuid(c.Id),
                ["txid"] = c.Txid,
                ["tipo"] = c.Tipo,
                ["loja_id"] = F.Uuid(v.LojaId),
                ["terminal_id"] = F.Uuid(v.TerminalId ?? Guid.Empty),
                ["venda_id"] = F.Uuid(v.Id),
                ["pagamento_venda_id"] = F.Uuid(c.PagamentoVendaId),
                ["psp"] = null,
                ["valor"] = F.Dinheiro(c.Valor),
                ["status"] = c.Status,
                ["qrcode_payload"] = c.QrcodePayload,
                ["expira_em"] = null,
                ["paga_em"] = F.DataHora(c.PagaEm),
                ["e2e_id"] = null,
                ["pagador_nome"] = c.PagadorNome,
                ["pagador_documento"] = null,
                ["valor_devolvido"] = F.Dinheiro(0m),
                ["devolvida_em"] = null,
            });
        }

        return lista;
    }

    /// <summary>
    /// Bloco <c>vasilhames</c> (só payload, PDV 10.12): cascos trazidos e cobrados por casco; os descontados na venda
    /// (C11c) vão nos <c>devolvidos</c>, e o valor deles no <c>desconto_total</c>. Os emprestados em comodato (F3-B40) só
    /// na v3, com a pessoa; abaixo dela (a forma B do <c>venda.cancelada</c>, sempre v1: a venda cancelada em andamento não
    /// empresta nada) saem com 0 e a pessoa nula, e a linha que fica sem nada não vai.
    /// </summary>
    private static JsonArray Vasilhames(Venda v, int versao)
    {
        var lista = new JsonArray();
        var comodato = versao >= VersaoVendaFinalizadaComodato;
        foreach (var r in v.ResumoVasilhames())
        {
            var emprestados = comodato ? (int)r.Emprestados : 0;
            if (r.Devolvidos <= 0m && r.Vendidos <= 0m && emprestados <= 0)
            {
                continue;
            }

            lista.Add(new JsonObject
            {
                ["produto_vasilhame_id"] = F.Uuid(r.ProdutoVasilhameId),
                ["devolvidos"] = (int)r.Devolvidos,
                ["vendidos"] = (int)r.Vendidos,
                ["emprestados"] = emprestados,
                ["pessoa_id"] = emprestados > 0 ? F.Uuid(r.PessoaId) : null,
            });
        }

        return lista;
    }
}
