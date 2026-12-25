using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Vendas;

namespace GenesisPDV.Core.Precos;

/// <summary>O instante (hora corrigida, PDV 30.5), o fuso e a loja da avaliação.</summary>
/// <param name="FormaPagamentoId">
/// A forma que paga a venda <b>inteira</b>, ou nulo (nenhum pagamento lançado, ou pagamento misto): só com ela entram as
/// promoções por forma de pagamento (F3-Q9, D80). Quem decide é a venda.
/// </param>
public sealed record ContextoPromocao(DateTimeOffset Agora, TimeZoneInfo Fuso, Guid LojaId, Guid? FormaPagamentoId = null);

/// <summary><c>itens_venda.desconto_promocao</c> e <c>promocao_id</c> de uma linha.</summary>
public sealed record DescontoPromocaoLinha(Guid PromocaoId, decimal Valor);

/// <summary>Uma promoção aplicada e quanto ela deu (a linha do cupom).</summary>
/// <param name="Sequencias">As linhas que receberam o desconto, em ordem.</param>
public sealed record PromocaoAplicada(Promocao Promocao, decimal Valor, IReadOnlyList<int> Sequencias);

/// <param name="Linhas">Por <c>sequencia</c>, só as linhas com desconto (sempre maior que zero).</param>
/// <param name="Aplicadas">Na ordem da primeira linha de cada uma.</param>
public sealed record ResultadoPromocoes(
    IReadOnlyDictionary<int, DescontoPromocaoLinha> Linhas,
    IReadOnlyList<PromocaoAplicada> Aplicadas)
{
    public static readonly ResultadoPromocoes Nenhuma = new(new Dictionary<int, DescontoPromocaoLinha>(), []);

    public decimal Total => Linhas.Values.Sum(l => l.Valor);
}

/// <summary>
/// Motor de promoções do caixa (PDV 11.4; Fase 3, F3-B35), puro e determinístico: recebe as linhas elegíveis com o preço
/// já resolvido (11.3 e a camada de acréscimos) e devolve o desconto de cada uma. A mesma venda dá sempre o mesmo resultado,
/// em qualquer ordem de entrada. Cada linha recebe <b>uma</b> promoção, a de maior desconto (F3-Q8, D79):
/// <list type="number">
/// <item>nas que valem linha a linha (% no item, preço fixo e forma de pagamento), a melhor de cada linha; no empate em
/// centavos, a maior prioridade, e depois o menor id;</item>
/// <item>o "leve N pague M" junta unidades de várias linhas: entra com o conjunto de linhas em que o desconto dele mais
/// supera o que essas linhas já teriam, e só se superar (ou empatar com prioridade maior).</item>
/// </list>
/// O desconto nunca deixa uma linha abaixo de R$ 0,01 (líquido mínimo, Padrões da Fase 3): o que passa disso não é dado,
/// nem passa para as linhas de outro grupo do "leve N pague M".
/// </summary>
public static class MotorPromocao
{
    /// <summary>Até quantos "leve N pague M" disputando linhas o motor confere todas as ordens de aplicação (4! = 24).</summary>
    private const int MaximoOrdens = 4;

    /// <summary>
    /// Alternativas guardadas por resto em <see cref="Propor"/>. Só há mais de uma quando o desconto do operador deixa
    /// linha sem espaço para a promoção. O teto limita o tempo: numa venda com muitas linhas assim, a escolha pode não ser a melhor.
    /// </summary>
    private const int MaximoAlternativas = 8;

    public static ResultadoPromocoes Avaliar(
        IReadOnlyCollection<LinhaPromocao> linhas,
        IEnumerable<Promocao> promocoes,
        ContextoPromocao contexto)
    {
        ArgumentNullException.ThrowIfNull(promocoes);
        ArgumentNullException.ThrowIfNull(contexto);
        return AvaliarVigentes(linhas, promocoes.Where(p =>
            (p.Regra is not RegraPromocao.FormaPagamento f || f.FormaPagamentoId == contexto.FormaPagamentoId)
            && p.ValeEm(contexto.Agora, contexto.Fuso, contexto.LojaId)));
    }

    /// <summary>
    /// Como o <see cref="Avaliar"/>, com as promoções já escolhidas por quem chama (vigência, loja e forma de pagamento): a
    /// venda mede a vigência das de item na última inclusão e a da forma de pagamento no lançamento (F3-B36).
    /// </summary>
    public static ResultadoPromocoes AvaliarVigentes(IReadOnlyCollection<LinhaPromocao> linhas, IEnumerable<Promocao> vigentes)
    {
        ArgumentNullException.ThrowIfNull(linhas);
        ArgumentNullException.ThrowIfNull(vigentes);
        if (linhas.Select(l => l.Sequencia).Distinct().Count() != linhas.Count)
        {
            throw new ArgumentException("Sequências repetidas nas linhas da promoção.", nameof(linhas));
        }

        var ordenadas = linhas.OrderBy(l => l.Sequencia).ToList();
        var individuais = new Dictionary<int, Candidato>();
        var grupos = new List<GrupoLevePague>();
        foreach (var promocao in vigentes.OrderBy(p => p.Id))
        {
            var atingidas = ordenadas.Where(promocao.Atinge).ToList();
            if (atingidas.Count == 0)
            {
                continue;
            }

            if (promocao.Regra is RegraPromocao.LevePague levePague)
            {
                grupos.Add(new GrupoLevePague(promocao, levePague, atingidas));
                continue;
            }

            // As faixas contam todas as unidades que a promoção atinge na venda, somadas: 3 de um vinho e 3 de outro = 6.
            var quantidade = atingidas.Sum(l => l.Quantidade);
            foreach (var linha in atingidas)
            {
                var valor = Math.Min(DescontoDaLinha(promocao.Regra, linha, quantidade), Espaco(linha));
                if (valor > 0m && (!individuais.TryGetValue(linha.Sequencia, out var atual) || Supera(promocao, valor, atual)))
                {
                    individuais[linha.Sequencia] = new Candidato(promocao, valor);
                }
            }
        }

        var descontos = new Dictionary<int, DescontoPromocaoLinha>();
        var usadas = AplicarLevePague(grupos, individuais, descontos);
        AplicarIndividuais([.. ordenadas.Where(l => !usadas.Contains(l.Sequencia))], individuais, descontos);
        if (descontos.Count == 0)
        {
            return ResultadoPromocoes.Nenhuma;
        }

        var porId = grupos.Select(g => g.Promocao).Concat(individuais.Values.Select(c => c.Promocao)).DistinctBy(p => p.Id).ToDictionary(p => p.Id);
        var aplicadas = descontos
            .OrderBy(d => d.Key)
            .GroupBy(d => d.Value.PromocaoId)
            .Select(g => new PromocaoAplicada(porId[g.Key], g.Sum(d => d.Value.Valor), [.. g.Select(d => d.Key)]))
            .ToList();
        return new ResultadoPromocoes(descontos, aplicadas);
    }

    /// <summary>
    /// O desconto da promoção numa linha (PDV 11.4), antes do líquido mínimo. O da forma de pagamento sai sem arredondar:
    /// ele é arredondado uma vez só, no total da promoção (<see cref="AplicarIndividuais"/>).
    /// </summary>
    private static decimal DescontoDaLinha(RegraPromocao regra, LinhaPromocao linha, decimal quantidade) => regra switch
    {
        RegraPromocao.DescontoPercentual p => p.Faixas.LastOrDefault(f => f.Quantidade <= quantidade) is { } faixa
            ? Arredondamento.ValorDoPercentual(linha.ValorBruto, faixa.Percentual)
            : 0m,
        RegraPromocao.PrecoFixo p => linha.ValorBruto - Arredondamento.Arred2(linha.Quantidade * p.Preco),
        RegraPromocao.FormaPagamento p => linha.Base * p.Percentual / 100m,
        _ => 0m,
    };

    /// <summary>
    /// Maior desconto em centavos; no empate, a maior prioridade (as promoções vêm em ordem de id, então a já escolhida
    /// ganha o resto). Comparar em centavos evita que a fração da forma de pagamento decida no lugar da prioridade.
    /// </summary>
    private static bool Supera(Promocao promocao, decimal valor, Candidato atual)
    {
        var (novo, antigo) = (Arredondamento.Arred2(valor), Arredondamento.Arred2(atual.Valor));
        return novo != antigo ? novo > antigo : promocao.Prioridade > atual.Promocao.Prioridade;
    }

    /// <param name="linhas">As que não entraram em nenhum "leve N pague M".</param>
    private static void AplicarIndividuais(
        List<LinhaPromocao> linhas,
        Dictionary<int, Candidato> individuais,
        Dictionary<int, DescontoPromocaoLinha> descontos)
    {
        var livres = linhas.Where(l => individuais.ContainsKey(l.Sequencia));
        foreach (var grupo in livres.GroupBy(l => individuais[l.Sequencia].Promocao.Id).ToList())
        {
            var promocao = individuais[grupo.First().Sequencia].Promocao;
            if (promocao.Regra is RegraPromocao.FormaPagamento)
            {
                // "5% no PIX" é 5% do que se paga: arredondar por linha daria 0 em 100 itens de R$ 0,09.
                Distribuir(promocao, [.. grupo], grupo.Sum(l => individuais[l.Sequencia].Valor), descontos);
                continue;
            }

            foreach (var linha in grupo)
            {
                descontos[linha.Sequencia] = new DescontoPromocaoLinha(promocao.Id, individuais[linha.Sequencia].Valor);
            }
        }
    }

    /// <summary>
    /// Aplica os "leve N pague M" e devolve as linhas que entraram em algum, inclusive a que completou o grupo e ficou com
    /// R$ 0,00 no rateio: a unidade dela já foi usada, e ela não recebe outra promoção (D79). Os que não têm linha em comum
    /// não se influenciam; os que têm são decididos juntos (<see cref="Combinar"/>).
    /// </summary>
    private static HashSet<int> AplicarLevePague(
        List<GrupoLevePague> grupos,
        Dictionary<int, Candidato> individuais,
        Dictionary<int, DescontoPromocaoLinha> descontos)
    {
        var usadas = new HashSet<int>();
        foreach (var disputa in Disputas(grupos))
        {
            foreach (var proposta in Combinar(disputa, individuais))
            {
                foreach (var bloco in proposta.Blocos)
                {
                    Distribuir(proposta.Promocao, bloco.Linhas, bloco.Valor, descontos);
                    usadas.UnionWith(bloco.Linhas.Select(l => l.Sequencia));
                }
            }
        }

        return usadas;
    }

    /// <summary>Junta os "leve N pague M" ligados por linhas em comum, direta ou indiretamente.</summary>
    private static List<List<GrupoLevePague>> Disputas(List<GrupoLevePague> grupos)
    {
        var disputas = new List<(List<GrupoLevePague> Grupos, HashSet<int> Linhas)>();
        foreach (var grupo in grupos)
        {
            var linhas = grupo.Linhas.Select(l => l.Sequencia).ToHashSet();
            var ligadas = disputas.Where(d => d.Linhas.Overlaps(linhas)).ToList();
            disputas.RemoveAll(ligadas.Contains);
            linhas.UnionWith(ligadas.SelectMany(d => d.Linhas));
            disputas.Add(([.. ligadas.SelectMany(d => d.Grupos), grupo], linhas));
        }

        return [.. disputas.Select(d => d.Grupos)];
    }

    /// <summary>
    /// Entre os "leve N pague M" que disputam linhas, entra primeiro o de maior ganho e os outros são refeitos com as linhas
    /// que sobraram. Com até <see cref="MaximoOrdens"/> deles, as outras ordens também são conferidas, e vale a de maior
    /// ganho somado; no empate, a primeira.
    /// </summary>
    private static List<Proposta> Combinar(List<GrupoLevePague> disputa, Dictionary<int, Candidato> individuais)
    {
        var ordem = disputa.OrderByDescending(g => g.Promocao.Prioridade).ThenBy(g => g.Promocao.Id).ToList();
        var melhor = PeloMaiorGanho(ordem, individuais);
        if (ordem.Count is < 2 or > MaximoOrdens)
        {
            return melhor;
        }

        var ganho = melhor.Sum(p => p.Ganho);
        Explorar(ordem, []);
        return melhor;

        void Explorar(List<GrupoLevePague> restantes, List<Proposta> feitas)
        {
            if (feitas.Sum(p => p.Ganho) is var total && total > ganho)
            {
                (melhor, ganho) = (feitas, total);
            }

            foreach (var grupo in restantes)
            {
                if (Propor(grupo, individuais) is { } proposta)
                {
                    Explorar(SemAsUsadas(restantes, proposta), [.. feitas, proposta]);
                }
            }
        }
    }

    private static List<Proposta> PeloMaiorGanho(List<GrupoLevePague> ordem, Dictionary<int, Candidato> individuais)
    {
        var feitas = new List<Proposta>();
        var candidatas = ordem.Select(g => (Grupo: g, Proposta: Propor(g, individuais))).Where(c => c.Proposta is not null).ToList();
        while (candidatas.Count > 0)
        {
            // MaxBy fica com o primeiro no empate: a ordem já é a da prioridade e do id.
            var melhor = candidatas.MaxBy(c => c.Proposta!.Ganho).Proposta!;
            feitas.Add(melhor);
            candidatas = [.. candidatas
                .Where(c => c.Grupo.Promocao.Id != melhor.Promocao.Id)
                .Select(c => SemAsUsadas([c.Grupo], melhor)[0] is var resto && resto.Linhas.Count < c.Grupo.Linhas.Count
                    ? (resto, Propor(resto, individuais))
                    : c)
                .Where(c => c.Item2 is not null)];
        }

        return feitas;
    }

    /// <summary>Os outros "leve N pague M", com as linhas que <paramref name="feita"/> deixou.</summary>
    private static List<GrupoLevePague> SemAsUsadas(List<GrupoLevePague> grupos, Proposta feita)
    {
        var usadas = feita.Blocos.SelectMany(b => b.Linhas).Select(l => l.Sequencia).ToHashSet();
        return [.. grupos
            .Where(g => g.Promocao.Id != feita.Promocao.Id)
            .Select(g => g with { Linhas = [.. g.Linhas.Where(l => !usadas.Contains(l.Sequencia))] })];
    }

    /// <summary>
    /// O melhor conjunto de linhas para um "leve N pague M". As unidades são agrupadas do maior preço para o menor (no mesmo
    /// preço, na ordem da venda), de <c>leve</c> em <c>leve</c>, e cada grupo dá (<c>leve − pague</c>) × o menor preço dele
    /// (PDV 11.4), até o que cabe nas linhas dele (<see cref="Somar"/>). Cada linha entra no grupo ou fica com a promoção
    /// individual dela; para decidir as seguintes bastam o resto da divisão das unidades já incluídas por <c>leve</c> e o que
    /// ainda cabe no grupo aberto, então a escolha é exata, em linhas × <c>leve</c> passos. Quando o desconto do operador aperta
    /// alguma linha, são até <see cref="MaximoAlternativas"/> alternativas por resto. Só unidades inteiras contam (1,500 kg = 1).
    /// </summary>
    private static Proposta? Propor(GrupoLevePague grupo, Dictionary<int, Candidato> individuais)
    {
        var (promocao, regra, atingidas) = grupo;

        // A linha sem nada a descontar (base de R$ 0,01 ou menos) fica fora: não tem onde receber a parte dela.
        var linhas = atingidas
            .Where(l => l.Quantidade >= 1m && l.PrecoUnitario > 0m && l.Base > Arredondamento.Centavo)
            .OrderByDescending(l => l.PrecoUnitario)
            .ThenBy(l => l.Sequencia)
            .ToList();
        if (linhas.Sum(Unidades) < regra.Leve)
        {
            return null;
        }

        // Se em cada linha cabe a parte proporcional das unidades dela, cabe tudo em qualquer conjunto: não há o que limitar.
        var aperta = linhas.Any(l => Espaco(l) * regra.Leve < Unidades(l) * l.PrecoUnitario * (regra.Leve - regra.Pague));
        var melhores = new List<Passo>?[regra.Leve];
        melhores[0] = [new Passo(0m, 0, 0m, null, null)];
        foreach (var linha in linhas)
        {
            var individual = individuais.GetValueOrDefault(linha.Sequencia);
            var preferencia = individual is null ? 0 : promocao.Prioridade > individual.Promocao.Prioridade ? 1 : -1;
            var maximo = (regra.Leve - regra.Pague) * linha.PrecoUnitario;
            var proximos = new List<Passo>?[regra.Leve];
            for (var resto = 0; resto < regra.Leve; resto++)
            {
                foreach (var passo in melhores[resto] ?? [])
                {
                    // Os preços só descem: guardar mais folga que o desconto de um grupo deste preço não muda nada adiante.
                    Manter(proximos, resto, new Passo(
                        passo.Desconto + (individual?.Valor ?? 0m), passo.Preferencia, Math.Min(passo.Folga, maximo), null, passo));
                    var (desconto, novoResto, folga) = Somar(regra, linha, resto, passo.Folga, aperta);
                    Manter(proximos, novoResto, new Passo(
                        passo.Desconto + desconto, passo.Preferencia + preferencia, Math.Min(folga, maximo), linha, passo));
                }
            }

            melhores = proximos;
        }

        var escolhido = melhores.SelectMany(m => m ?? []).Aggregate((a, b) => b.Supera(a) ? b : a);
        var incluidas = new List<LinhaPromocao>();
        for (var p = escolhido; p is not null; p = p.Anterior)
        {
            if (p.Incluida is { } linha)
            {
                incluidas.Add(linha);
            }
        }

        // As unidades que sobram (as mais baratas) não completam grupo: a linha só delas não participa.
        incluidas.Reverse();
        var completas = decimal.Floor(incluidas.Sum(Unidades) / regra.Leve) * regra.Leve;
        var participantes = new List<LinhaPromocao>();
        var contadas = 0m;
        foreach (var linha in incluidas.TakeWhile(_ => contadas < completas))
        {
            participantes.Add(linha);
            contadas += Unidades(linha);
        }

        var blocos = Blocos(regra, participantes);
        var valor = blocos.Sum(b => b.Valor);
        var substituidas = participantes.Select(l => individuais.GetValueOrDefault(l.Sequencia)).OfType<Candidato>().ToList();
        var ganho = Arredondamento.Arred2(valor - substituidas.Sum(c => c.Valor));
        var vale = ganho > 0m || (ganho == 0m && substituidas.Count > 0 && substituidas.All(c => promocao.Prioridade > c.Promocao.Prioridade));
        return valor > 0m && vale ? new Proposta(promocao, blocos, ganho) : null;
    }

    /// <summary>
    /// Separa as linhas onde um grupo termina junto com a linha: o desconto de um bloco nunca vai para as linhas de outro.
    /// O valor é arredondado no acumulado da promoção, para a soma dos blocos ser a do total arredondado uma vez só.
    /// </summary>
    private static List<Bloco> Blocos(RegraPromocao.LevePague regra, List<LinhaPromocao> participantes)
    {
        var blocos = new List<Bloco>();
        var abertas = new List<LinhaPromocao>();
        var (resto, folga, total, fechado) = (0, 0m, 0m, 0m);
        for (var i = 0; i < participantes.Count; i++)
        {
            abertas.Add(participantes[i]);
            (var desconto, resto, folga) = Somar(regra, participantes[i], resto, folga, aperta: true);
            total += desconto;
            if (resto == 0 || i == participantes.Count - 1)
            {
                var acumulado = Arredondamento.Arred2(total);
                blocos.Add(new Bloco(abertas, acumulado - fechado));
                (abertas, fechado) = ([], acumulado);
            }
        }

        return blocos;
    }

    /// <summary>
    /// Junta uma linha às unidades já agrupadas e devolve o desconto dos grupos que ela fecha. Cada grupo só desconta das
    /// linhas que têm unidade nele, sem deixar nenhuma abaixo de R$ 0,01: primeiro da <paramref name="folga"/> (o que ainda
    /// cabe nas linhas anteriores do grupo aberto, que não entram em mais nenhum), depois desta linha.
    /// </summary>
    /// <param name="aperta">Falso quando se sabe que tudo cabe: não conta o espaço das linhas.</param>
    private static (decimal Desconto, int Resto, decimal Folga) Somar(
        RegraPromocao.LevePague regra, LinhaPromocao linha, int resto, decimal folga, bool aperta)
    {
        var porGrupo = (regra.Leve - regra.Pague) * linha.PrecoUnitario;
        var total = resto + Unidades(linha);
        var grupos = decimal.Floor(total / regra.Leve);
        var novoResto = (int)(total % regra.Leve);
        if (!aperta)
        {
            return (grupos * porGrupo, novoResto, 0m);
        }

        var espaco = Espaco(linha);
        if (grupos == 0m)
        {
            return (0m, novoResto, folga + espaco);
        }

        var desconto = 0m;
        if (resto > 0)
        {
            desconto = Math.Min(porGrupo, folga + espaco);
            espaco -= Math.Max(0m, desconto - folga);
            grupos--;
        }

        var inteiros = Math.Min(grupos * porGrupo, espaco);
        return (desconto + inteiros, novoResto, novoResto == 0 ? 0m : espaco - inteiros);
    }

    /// <summary>Guarda o passo se nenhum outro do mesmo resto é tão bom em desconto <b>e</b> em folga, e tira os que ele torna inúteis.</summary>
    private static void Manter(List<Passo>?[] passos, int resto, Passo novo)
    {
        var atuais = passos[resto] ??= [];
        for (var i = atuais.Count - 1; i >= 0; i--)
        {
            var atual = atuais[i];
            if (!novo.Supera(atual) && atual.Folga >= novo.Folga)
            {
                return;
            }

            if (!atual.Supera(novo) && novo.Folga >= atual.Folga)
            {
                atuais.RemoveAt(i);
            }
        }

        atuais.Add(novo);
        if (atuais.Count <= MaximoAlternativas)
        {
            return;
        }

        var pior = 0;
        for (var i = 1; i < atuais.Count; i++)
        {
            if (atuais[pior].Supera(atuais[i]))
            {
                pior = i;
            }
        }

        atuais.RemoveAt(pior);
    }

    private static decimal Unidades(LinhaPromocao linha) => decimal.Floor(linha.Quantidade);

    /// <summary>O maior desconto que a linha recebe sem ficar abaixo de R$ 0,01.</summary>
    private static decimal Espaco(LinhaPromocao linha) => linha.Base - Arredondamento.Centavo;

    /// <summary>
    /// Reparte o desconto da promoção entre as linhas dela, em centavos, na proporção do valor de cada uma, pela mesma
    /// regra do desconto no total (<see cref="Rateio"/>, PDV 12.4): Σ exata e nenhuma linha abaixo de R$ 0,01.
    /// </summary>
    private static void Distribuir(
        Promocao promocao,
        IReadOnlyList<LinhaPromocao> linhas,
        decimal valor,
        Dictionary<int, DescontoPromocaoLinha> descontos)
    {
        var bases = Bases(linhas);
        var total = Math.Min(Arredondamento.Arred2(valor), Rateio.DescontoMaximo(bases));
        foreach (var (sequencia, parte) in Rateio.Distribuir(bases, total, TipoRateio.Desconto))
        {
            if (parte > 0m)
            {
                descontos[sequencia] = new DescontoPromocaoLinha(promocao.Id, parte);
            }
        }
    }

    private static List<BaseRateio> Bases(IEnumerable<LinhaPromocao> linhas) => [.. linhas.Select(l => new BaseRateio(l.Sequencia, l.Base))];

    /// <summary>A melhor promoção individual de uma linha; <paramref name="Valor"/> é a fração exata na forma de pagamento.</summary>
    private sealed record Candidato(Promocao Promocao, decimal Valor);

    /// <summary>Um "leve N pague M" vigente e as linhas que ele atinge e ainda estão livres.</summary>
    private sealed record GrupoLevePague(Promocao Promocao, RegraPromocao.LevePague Regra, List<LinhaPromocao> Linhas);

    /// <summary>Linhas ligadas por grupos em comum e o desconto delas, que só elas recebem.</summary>
    private sealed record Bloco(IReadOnlyList<LinhaPromocao> Linhas, decimal Valor);

    /// <param name="Ganho">Quanto o conjunto passa do que as linhas teriam com as promoções individuais.</param>
    private sealed record Proposta(Promocao Promocao, IReadOnlyList<Bloco> Blocos, decimal Ganho);

    /// <summary>Um passo da escolha das linhas do "leve N pague M": uma alternativa para um resto de unidades.</summary>
    /// <param name="Preferencia">Desempate pela prioridade: +1 por linha tirada de uma individual menos prioritária, −1 da que não é.</param>
    /// <param name="Folga">O que ainda cabe de desconto nas linhas do grupo aberto.</param>
    private sealed record Passo(decimal Desconto, int Preferencia, decimal Folga, LinhaPromocao? Incluida, Passo? Anterior)
    {
        public bool Supera(Passo outro) =>
            Desconto != outro.Desconto ? Desconto > outro.Desconto : Preferencia > outro.Preferencia;
    }
}
