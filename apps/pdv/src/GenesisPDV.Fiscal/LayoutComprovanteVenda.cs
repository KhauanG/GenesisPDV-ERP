using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Hardware.Impressora;

namespace GenesisPDV.Fiscal;

/// <summary>Comprovante de venda não fiscal (PDV 19.2), com "NÃO É DOCUMENTO FISCAL" no topo e no rodapé.</summary>
public static class LayoutComprovanteVenda
{
    public const string AvisoNaoFiscal = "*** NÃO É DOCUMENTO FISCAL ***";

    /// <summary>
    /// Marca da reimpressão (PDV 22.2): "2ª VIA - REIMPRESSÃO dd/mm hh:mm" (o travessão vira hífen: a página 860 da
    /// impressora não o tem).
    /// </summary>
    public const string MarcaReimpressao = "2ª VIA - REIMPRESSÃO";

    /// <summary>
    /// Reimpressão (PDV 22.2; Fase 1C, C11b): o mesmo conteúdo do original, precedido da marca com a hora da reimpressão
    /// no fuso da loja. O original já começa com a inicialização da impressora (ESC @), então a marca não muda o resto.
    /// </summary>
    public static byte[] Reimpressao(byte[] original, DateTimeOffset agora, string fusoHorario, int colunas = 48)
    {
        ArgumentNullException.ThrowIfNull(original);
        var quando = TimeZoneInfo.ConvertTime(agora, DiaOperacional.ObterFuso(fusoHorario));
        var marca = new ConstrutorEscPos(colunas)
            .Centro($"{MarcaReimpressao} {quando.ToString("dd/MM HH:mm", NumeroBr.Cultura)}", negrito: true)
            .Separador('=')
            .ParaBytes();
        return [.. marca, .. original];
    }

    /// <summary>
    /// O topo e o rodapé do comprovante da baixa interna (PDV 16.14; F3-B52). O travessão do plano vira hífen: a página 860
    /// da impressora não o tem.
    /// </summary>
    public const string AvisoBaixaInterna = "BAIXA INTERNA - NÃO É DOCUMENTO FISCAL";

    /// <summary>
    /// A venda paga só com a forma de baixa interna (aprovada, ou estornada depois do cancelamento): sai pelo
    /// <see cref="GerarBaixaInterna"/>, nunca como comprovante de venda.
    /// </summary>
    public static bool EhBaixaInterna(Venda venda)
    {
        ArgumentNullException.ThrowIfNull(venda);
        var pagos = venda.Pagamentos.Where(p => p.Status is StatusPagamento.Aprovado or StatusPagamento.Estornado).ToList();
        return pagos.Count > 0 && pagos.All(p => p.TipoForma == RegrasFormaPagamento.TipoBaixaInterna);
    }

    public static byte[] Gerar(Venda venda, CabecalhoDocumento c, int colunas = 48, bool imprimeItensCancelados = false)
    {
        ArgumentNullException.ThrowIfNull(venda);
        ArgumentNullException.ThrowIfNull(c);
        if (EhBaixaInterna(venda))
        {
            return GerarBaixaInterna(venda, c, colunas);
        }

        var fuso = DiaOperacional.ObterFuso(c.FusoHorario);
        var quando = TimeZoneInfo.ConvertTime(venda.FinalizadaEm ?? venda.IniciadaEm, fuso);
        var p = new ConstrutorEscPos(colunas);

        // O logotipo da loja (F3-B25; SYNC 6.12), centralizado acima do nome: só a referência pelo sha256, a imagem entra na
        // hora de imprimir (o canônico da fila fica pequeno). Sem ele, o cupom sai igual ao de antes.
        if (c.LogotipoSha256 is { } logotipo)
        {
            p.Logotipo(logotipo);
        }

        p.Centro(c.NomeLoja.ToUpperInvariant(), negrito: true);
        p.Centro(c.RazaoSocial.ToUpperInvariant());
        if (c.Cnpj is not null || c.InscricaoEstadual is not null)
        {
            p.Centro($"CNPJ {c.Cnpj ?? "-"}  IE {c.InscricaoEstadual ?? "-"}");
        }

        if (c.Endereco is not null)
        {
            p.Centro(c.Endereco);
        }

        if (c.Telefone is not null)
        {
            p.Centro($"Tel {c.Telefone}");
        }

        p.Separador();
        p.Centro(AvisoNaoFiscal, negrito: true);
        p.Centro(c.TituloRecibo);
        p.Colunado($"Venda: {venda.NumeroExibicao}", quando.ToString("dd/MM/yyyy HH:mm", NumeroBr.Cultura));
        p.Linha($"Caixa: {venda.NumeroCaixa:00}  Operador: {c.NomeOperador.ToUpperInvariant()}");
        if (c.NomeVendedor is { } vendedor)
        {
            // PDV 15 (F3-B28): "Vendedor: JOÃO" (ou "Atendente: JOÃO"); sem vendedor, o cupom sai igual ao de antes.
            p.Linha($"{c.RotuloVendedor}: {vendedor.ToUpperInvariant()}");
        }

        if (venda.CpfCnpjNota is { } doc)
        {
            p.Linha($"Cliente: {(doc.Length == 11 ? "CPF" : "CNPJ")} {doc}");
        }

        if (venda.NomeNota is { } nome)
        {
            p.Linha($"Nome: {nome.ToUpperInvariant()}");
        }

        p.Separador();
        p.Linha("#  Descrição");
        p.Colunado("   Qtd x Unit.", "Total");
        p.Separador();
        var combosImpressos = new HashSet<Guid>();
        foreach (var item in venda.Itens.Where(i => imprimeItensCancelados || !i.Cancelado))
        {
            if (item.Kit is { } kit)
            {
                if (combosImpressos.Add(kit.GrupoId))
                {
                    ImprimirCombo(p, venda, item, kit, imprimeItensCancelados);
                }

                continue;
            }

            p.Linha($"{item.Sequencia,-2} {item.Descricao}{(item.EhCasco ? " (casco)" : string.Empty)}");
            if (item.Embalagem is { } embalagem)
            {
                p.Linha($"   {embalagem.Sigla ?? "EMB"} {embalagem.Fator:0.###}" +
                        (embalagem.Preco is { } pe ? $" x {NumeroBr.Preco(pe)}" : string.Empty));
            }

            // Complementos (PDV 10.2, 19.2; F3-B15): um por linha, sob o item, com o adicional por unidade (já no unitário).
            foreach (var complemento in item.Complementos)
            {
                p.Linha($"   {complemento.Texto}");
            }

            // Lote (PDV 10.8; F3-B20): o da lista com a validade, ou o digitado "(não cadastrado)".
            if (item.Lote is { } lote)
            {
                p.Linha($"   {lote.Texto}");
            }

            // Gelado (PDV 11.4; F3-B18): o acréscimo por unidade, já no unitário.
            if (item.Gelado)
            {
                p.Linha($"   GELADO (+{NumeroBr.Preco(item.AcrescimoGelada)})");
            }

            p.Colunado(
                $"   {NumeroBr.Quantidade(item.Quantidade)} {item.Unidade} x {NumeroBr.Preco(item.PrecoUnitario)}",
                item.Cancelado ? "CANCELADO" : NumeroBr.Dinheiro(item.ValorBruto));
            if (!item.Cancelado && RotuloAtacado(item) is { } rotulo)
            {
                p.Linha($"   {rotulo}");
            }

            if (!item.Cancelado && item.DescontoItem > 0m)
            {
                p.Colunado("   Desconto item", "-" + NumeroBr.Dinheiro(item.DescontoItem));
            }

            // Promoção do item (PDV 11.4, 19.2; F3-B36); a da forma de pagamento sai somada no rodapé.
            if (!item.Cancelado && item.DescontoPromocao > 0m && !DaForma(item))
            {
                p.Colunado($"   {Promocao(item)?.Nome.ToUpperInvariant() ?? "PROMOÇÃO"}", "-" + NumeroBr.Dinheiro(item.DescontoPromocao));
            }
        }

        var devolvidos = venda.ResumoVasilhames().Sum(r => r.Devolvidos);
        if (devolvidos > 0m)
        {
            p.Linha($"Cascos devolvidos: {devolvidos:0.###}");
        }

        // Desconto pelo valor do casco (10.12, O14; C11c): os vazios a mais, um casco por linha. Somam também em
        // "Cascos devolvidos" e no "Descontos" do rodapé (é parte do desconto no total).
        foreach (var casco in venda.CascosDescontados)
        {
            p.Linha($"Desconto casco: {casco.Descricao}");
            p.Colunado($"   {casco.Quantidade} x {NumeroBr.Preco(casco.PrecoUnitario)}", "-" + NumeroBr.Dinheiro(casco.Valor));
        }

        p.Separador();
        var descontos = venda.DescontoItens + venda.DescontoTotal;
        p.Colunado($"Itens: {venda.QtdItens}", $"Subtotal {NumeroBr.Dinheiro(venda.SubtotalBruto),9}");
        if (descontos > 0m)
        {
            p.Colunado(string.Empty, $"Descontos {("-" + NumeroBr.Dinheiro(descontos)),9}");
        }

        if (venda.AcrescimoTotal > 0m)
        {
            p.Colunado(string.Empty, $"Acréscimos {NumeroBr.Dinheiro(venda.AcrescimoTotal),9}");
        }

        p.Negrito(true).Colunado(string.Empty, $"TOTAL R$ {NumeroBr.Dinheiro(venda.Total),9}").Negrito(false);
        if (venda.EconomiaAtacado > 0m)
        {
            p.Linha($"Economia no atacado: R$ {NumeroBr.Dinheiro(venda.EconomiaAtacado)}");
        }

        // "Desconto PIX à vista: -R$ 3,76" (PDV 11.4; F3-B36): já dentro do "Descontos" acima.
        if (venda.ItensAtivos.Where(DaForma).Sum(i => i.DescontoPromocao) is > 0m and var daForma)
        {
            var forma = venda.PagamentosAtivos.FirstOrDefault()?.DescricaoForma ?? "da forma de pagamento";
            p.Linha($"Desconto {forma} à vista: -R$ {NumeroBr.Dinheiro(daForma)}");
        }

        p.Separador();
        foreach (var pagamento in venda.PagamentosAtivos)
        {
            // Cartão na maquininha (16.5): a bandeira e as parcelas informativas ao lado da forma.
            var detalhe = pagamento.Detalhe.BandeiraNome is { } bandeira
                ? $" {bandeira.ToUpperInvariant()}" + (pagamento.Parcelas > 1 ? $" {pagamento.Parcelas}X" : string.Empty)
                : string.Empty;
            p.Colunado(pagamento.DescricaoForma + detalhe, NumeroBr.Dinheiro(pagamento.ValorRecebido ?? pagamento.Valor));
            // O vale (PDV 16.11; F3-B46): o saldo que fica com o cliente e até quando vale (o travessão vira hífen: página 860).
            if (pagamento.ValeId is { } valeId && c.Vales?.GetValueOrDefault(valeId) is { } vale)
            {
                p.Linha($"Saldo restante do vale: R$ {NumeroBr.Dinheiro(vale.SaldoRestante)} - válido até {vale.Validade.ToString("dd/MM/yyyy", NumeroBr.Cultura)}");
            }
        }

        if (venda.Troco > 0m)
        {
            p.Colunado("Troco", NumeroBr.Dinheiro(venda.Troco));
        }

        p.Separador();
        if (c.FraseRodape is not null)
        {
            p.Centro(c.FraseRodape);
        }

        p.Centro(AvisoNaoFiscal, negrito: true);
        p.Centro($"GenesisPDV v{c.VersaoApp}");
        p.Cortar();
        return p.ParaBytes();

        NomePromocao? Promocao(ItemVenda item) => item.PromocaoId is { } id ? c.Promocoes?.GetValueOrDefault(id) : null;
        bool DaForma(ItemVenda item) => Promocao(item) is { DaFormaDePagamento: true };
    }

    /// <summary>
    /// Comprovante da baixa interna (PDV 16.14; F3-B52), uma via: "BAIXA INTERNA - NÃO É DOCUMENTO FISCAL" no topo e no
    /// rodapé, a loja, a forma ("Avarias", "Baixas de utilização em loja"), o número e a data e hora, o operador, quem
    /// liberou, o motivo e os itens com as quantidades, sem preço (a baixa vale pelo custo, na nuvem), sem cliente nem
    /// CPF e sem logotipo nem frase de rodapé: é um registro interno, não um cupom para o cliente.
    /// </summary>
    public static byte[] GerarBaixaInterna(Venda venda, CabecalhoDocumento c, int colunas = 48)
    {
        ArgumentNullException.ThrowIfNull(venda);
        ArgumentNullException.ThrowIfNull(c);
        var fuso = DiaOperacional.ObterFuso(c.FusoHorario);
        var quando = TimeZoneInfo.ConvertTime(venda.FinalizadaEm ?? venda.IniciadaEm, fuso);
        var forma = venda.Pagamentos.FirstOrDefault(p => p.TipoForma == RegrasFormaPagamento.TipoBaixaInterna)?.DescricaoForma ?? "Baixa interna";
        var p = new ConstrutorEscPos(colunas);
        p.Centro(AvisoBaixaInterna, negrito: true);
        p.Separador();
        p.Centro(c.NomeLoja.ToUpperInvariant(), negrito: true);
        p.Centro(forma.ToUpperInvariant());
        p.Colunado($"Venda: {venda.NumeroExibicao}", quando.ToString("dd/MM/yyyy HH:mm", NumeroBr.Cultura));
        p.Linha($"Caixa: {venda.NumeroCaixa:00}  Operador: {c.NomeOperador.ToUpperInvariant()}");
        if (c.LiberouBaixaInterna is { } liberou)
        {
            p.Linha($"Liberado por: {liberou.ToUpperInvariant()}");
        }

        p.Linha($"Motivo: {venda.Observacao ?? "-"}");
        p.Separador();
        p.Colunado("#  Descrição", "Qtd");
        p.Separador();
        foreach (var item in venda.ItensAtivos)
        {
            p.Colunado($"{item.Sequencia,-2} {item.Descricao}{(item.EhCasco ? " (casco)" : string.Empty)}",
                $"{NumeroBr.Quantidade(item.Quantidade)} {item.Unidade}");
        }

        p.Separador();
        p.Linha($"Itens: {venda.QtdItens}");
        p.Linha("Fora das vendas: a saída vale pelo custo.");
        p.Separador();
        p.Centro(AvisoBaixaInterna, negrito: true);
        p.Centro($"GenesisPDV v{c.VersaoApp}");
        p.Cortar();
        return p.ParaBytes();
    }

    /// <summary>
    /// Combo (PDV 10.9.1, 19.2): a linha do combo com nome, quantidade × preço do combo e total e, embaixo, os
    /// componentes escolhidos com a quantidade, sem preço próprio, e a troca marcada ("MONSTER 2L (troca +2,00)").
    /// </summary>
    private static void ImprimirCombo(ConstrutorEscPos p, Venda venda, ItemVenda primeira, DadosKit kit, bool imprimeCancelados)
    {
        var linhas = venda.LinhasDoCombo(kit.GrupoId, incluirCanceladas: primeira.Cancelado && imprimeCancelados);
        p.Linha($"{primeira.Sequencia,-2} {kit.Descricao}");
        p.Colunado(
            $"   {NumeroBr.Quantidade(kit.Quantidade)} UN x {NumeroBr.Preco(kit.PrecoUnitario)}",
            primeira.Cancelado ? "CANCELADO" : NumeroBr.Dinheiro(linhas.Sum(l => l.ValorBruto)));
        foreach (var linha in linhas)
        {
            var troca = linha.Kit!.AlternativaId is null
                ? string.Empty
                : linha.Kit.Acrescimo > 0m ? $" (troca +{NumeroBr.Dinheiro(linha.Kit.Acrescimo)})" : " (troca)";
            p.Linha($"     {linha.Quantidade.ToString("0.###", NumeroBr.Cultura)} {linha.Descricao}{troca}");
        }

        var desconto = linhas.Sum(l => l.DescontoItem);
        if (!primeira.Cancelado && desconto > 0m)
        {
            p.Colunado("   Desconto combo", "-" + NumeroBr.Dinheiro(desconto));
        }
    }

    /// <summary>"ATACADO 12+ (varejo 3,49)" ou "MIX LATAS 350ML 12+ (varejo 3,49)" abaixo do item (11.3.1).</summary>
    public static string? RotuloAtacado(ItemVenda item)
    {
        ArgumentNullException.ThrowIfNull(item);
        if (!OrigemPreco.PorQuantidade(item.OrigemPreco))
        {
            return null;
        }

        // Só o limiar do snapshot: sem ele (venda recuperada sem snapshot) sai sem "12+", nunca a quantidade do cliente.
        var limiar = item.LimiarPreco?.ToString("0.###", NumeroBr.Cultura);
        var nome = item.OrigemPreco == OrigemPreco.GrupoMix ? item.NomeGrupoPreco ?? "MIX" : "ATACADO";
        // Com complementos, o varejo também leva os adicionais (a mesma base do unitário da linha).
        var varejo = item.PrecoVarejoComAcrescimos is { } v ? $" (varejo {NumeroBr.Preco(v)})" : string.Empty;
        return $"{nome}{(limiar is null ? string.Empty : $" {limiar}+")}{varejo}";
    }
}
