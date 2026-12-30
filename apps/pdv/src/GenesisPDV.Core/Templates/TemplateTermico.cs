using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace GenesisPDV.Core.Templates;

/// <summary>Uma linha da lista de itens do template (<c>{{orcamento.itens}}</c>): os textos já formatados (o <c>ItemTemplate</c> do shared).</summary>
public sealed record ItemTemplate(string Codigo, string Descricao, string Quantidade, string Unidade, string PrecoUnitario, string Desconto, string Total)
{
    /// <summary>O desconto do item que sai no papel: preenchido e diferente de zero (o <c>temDescontoItem</c> do shared).</summary>
    public bool TemDesconto => !EspacoDasPontas.EmBranco(Desconto) && EspacoDasPontas.Aparar(Desconto) != "R$ 0,00";
}

/// <summary>O tipo de um bloco do template na térmica.</summary>
public enum TipoBlocoTermico
{
    /// <summary>Centralizado e em negrito (os títulos <c>h1</c>..<c>h4</c>).</summary>
    Titulo,

    /// <summary>Uma linha (quebra na palavra); vazia, uma linha em branco.</summary>
    Texto,

    /// <summary>O <see cref="BlocoTermico.Texto"/> à esquerda e a <see cref="BlocoTermico.Direita"/> encostada à direita.</summary>
    Colunas,

    /// <summary>Uma linha de traços na largura do papel (o <c>hr</c>).</summary>
    Separador,

    /// <summary>A lista dos itens (<see cref="BlocoTermico.Itens"/>; nula antes de renderizar).</summary>
    Itens,
}

/// <summary>Um bloco do template na térmica (o <c>BlocoTermico</c> do shared): nas colunas, o <see cref="Texto"/> é a esquerda.</summary>
public sealed record BlocoTermico(TipoBlocoTermico Tipo, string Texto = "", string Direita = "", IReadOnlyList<ItemTemplate>? Itens = null);

/// <summary>Uma variável do catálogo do orçamento: o nome canônico, os sinônimos e se é a lista dos itens.</summary>
public sealed record VariavelTemplate(string Nome, IReadOnlyList<string> Sinonimos, bool Itens = false);

/// <summary>
/// O catálogo das variáveis do <c>orcamento_logado</c> (o <c>CATALOGO_VARIAVEIS_TEMPLATE</c> do shared, na mesma ordem;
/// os vetores <c>orcamento.termico.vetores.json</c> conferem): a variável fora dele sai vazia no papel.
/// </summary>
public static class CatalogoTemplateOrcamento
{
    public const string Itens = "orcamento.itens";

    public static readonly IReadOnlyList<VariavelTemplate> Variaveis =
    [
        V("empresa.razao_social"), V("empresa.nome_fantasia"), V("empresa.cnpj"), V("empresa.telefone"), V("empresa.email"),
        V("loja.nome"), V("loja.nome_fantasia"), V("loja.razao_social"), V("loja.cnpj"), V("loja.ie"), V("loja.endereco"),
        V("loja.telefone"), V("loja.frase_rodape_cupom"),
        V("cliente.nome"), V("cliente.documento"), V("cliente.telefone"), V("cliente.email"),
        V("orcamento.codigo", "orcamento.numero"), V("orcamento.data"), V("orcamento.validade"), V("orcamento.vendedor"),
        V("orcamento.observacoes"), new(Itens, ["itens"], Itens: true),
        V("totais.subtotal"), V("totais.desconto"), V("totais.acrescimo"), V("totais.frete"), V("orcamento.total", "totais.total"),
        V("condicoes_pagamento"),
    ];

    private static readonly Dictionary<string, string> Nomes = Montar();

    /// <summary>
    /// O nome canônico do que está entre as chaves (sem os espaços das pontas, os do <c>trim</c> do JavaScript, como o
    /// <c>nomeCanonicoVariavel</c> do shared), ou nulo fora do catálogo.
    /// </summary>
    public static string? Canonico(string bruto) => Nomes.GetValueOrDefault(EspacoDasPontas.Aparar(bruto));

    private static VariavelTemplate V(string nome, params string[] sinonimos) => new(nome, sinonimos);

    private static Dictionary<string, string> Montar()
    {
        var mapa = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var v in Variaveis)
        {
            mapa[v.Nome] = v.Nome;
            foreach (var s in v.Sinonimos)
            {
                mapa[s] = v.Nome;
            }
        }

        return mapa;
    }
}

/// <summary>
/// O template de orçamento da nuvem na térmica do caixa (Fase 3, F3-B76; F3-Q51 = D294, padrão (A); README do PDV › decisão
/// 148): o <c>orcamento_logado</c> é HTML para o A4 do ERP, e o caixa o converte em blocos de texto (título, linha, duas
/// colunas, separador e a lista dos itens) com as variáveis preenchidas. O mesmo algoritmo do
/// <c>packages/shared/src/templates-termico.ts</c> (a pré-visualização do ERP), conferido pelos mesmos vetores
/// (<c>orcamento.termico.vetores.json</c>). Só as marcas que a sanitização da nuvem deixa passar são estrutura; as outras
/// são texto corrido, e <c>script</c>, <c>style</c> e afins saem inteiros. Nada aqui lança com HTML malformado.
/// </summary>
public static partial class TemplateTermico
{
    /// <summary>
    /// O <c>orcamento_logado</c> que o seed grava em toda empresa (o <c>CONTEUDO_PADRAO_FABRICA_ORCAMENTO</c> do shared): sem
    /// data, validade nem telefone, mais pobre que o layout simples do caixa, que continua valendo enquanto a loja não o edita.
    /// </summary>
    public const string ConteudoPadraoFabrica =
        "<h1>Orçamento {{orcamento.codigo}}</h1><p>Cliente: {{cliente.nome}}</p>{{orcamento.itens}}<p>Total: {{orcamento.total}}</p>";

    private static readonly HashSet<string> SemTexto = new(["script", "style", "textarea", "option", "noscript"], StringComparer.Ordinal);

    private static readonly Dictionary<string, string> Entidades = new(StringComparer.Ordinal)
    {
        ["amp"] = "&",
        ["lt"] = "<",
        ["gt"] = ">",
        ["quot"] = "\"",
        ["apos"] = "'",
        ["nbsp"] = "\u00a0",
    };

    [GeneratedRegex(@"\{\{([^{}]*)\}\}")]
    private static partial Regex Marcacao();

    [GeneratedRegex(@"&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]+);")]
    private static partial Regex Entidade();

    [GeneratedRegex(@"[ \t\n\r\f]+")]
    private static partial Regex EspacoHtml();

    [GeneratedRegex(@"\G<(/?)([a-zA-Z][a-zA-Z0-9]*)")]
    private static partial Regex Cabeca();

    [GeneratedRegex(@"[\u0000-\u0008\u000B-\u001F\u007F]")]
    private static partial Regex Controle();

    /// <summary>O template é o padrão de fábrica, sem nenhuma edição da loja (o caixa imprime o layout simples).</summary>
    public static bool EhPadraoDeFabrica(string? conteudo) => string.Equals(conteudo, ConteudoPadraoFabrica, StringComparison.Ordinal);

    /// <summary>Tira os caracteres de controle do valor (um ESC viraria comando da impressora); o <c>\r\n</c> vira <c>\n</c>.</summary>
    public static string LimparTextoTermico(string texto) => Controle().Replace(texto.Replace("\r\n", "\n").Replace('\r', '\n'), string.Empty);

    /// <summary>
    /// Os blocos do template (o <c>blocosTermicos</c> do shared): cada parágrafo, título, item de lista ("- " ou "1. ", recuado
    /// no aninhado), linha de <c>pre</c> e linha de tabela vira uma linha; o <c>br</c> quebra; o <c>hr</c> vira separador; a
    /// linha de tabela com duas células vira duas colunas; a marca da lista de itens vira o bloco dos itens; o parágrafo
    /// vazio vira uma linha em branco. As variáveis ficam no texto.
    /// </summary>
    public static IReadOnlyList<BlocoTermico> Blocos(string html) => new Conversor(html ?? string.Empty).Converter();

    /// <summary>
    /// Os blocos com os valores (o <c>renderizarBlocosTermicos</c> do shared): a variável sem valor ou fora do catálogo sai
    /// vazia; a linha que tinha variável e ficou em branco sai do papel; o valor com quebras vira várias linhas (nas colunas,
    /// a quebra vira espaço); a lista dos itens leva os itens (sem itens, não sai).
    /// </summary>
    public static IReadOnlyList<BlocoTermico> Renderizar(
        IReadOnlyList<BlocoTermico> blocos, IReadOnlyDictionary<string, string?> valores, IReadOnlyList<ItemTemplate> itens)
    {
        ArgumentNullException.ThrowIfNull(blocos);
        ArgumentNullException.ThrowIfNull(valores);
        ArgumentNullException.ThrowIfNull(itens);
        var saida = new List<BlocoTermico>();
        foreach (var b in blocos)
        {
            switch (b.Tipo)
            {
                case TipoBlocoTermico.Separador:
                    saida.Add(b);
                    break;
                case TipoBlocoTermico.Itens:
                    if (itens.Count > 0)
                    {
                        saida.Add(new BlocoTermico(TipoBlocoTermico.Itens, Itens: itens));
                    }

                    break;
                case TipoBlocoTermico.Colunas:
                    {
                        var (esquerda, comE) = Preencher(b.Texto, valores);
                        var (direita, comD) = Preencher(b.Direita, valores);
                        esquerda = EspacoDasPontas.Aparar(esquerda.Replace('\n', ' '));
                        direita = EspacoDasPontas.Aparar(direita.Replace('\n', ' '));
                        if ((comE || comD) && esquerda.Length == 0 && direita.Length == 0)
                        {
                            break;
                        }

                        saida.Add(new BlocoTermico(TipoBlocoTermico.Colunas, esquerda, direita));
                        break;
                    }

                default:
                    {
                        var (texto, comVariavel) = Preencher(b.Texto, valores);
                        if (comVariavel && EspacoDasPontas.EmBranco(texto))
                        {
                            break;
                        }

                        foreach (var linha in texto.Split('\n'))
                        {
                            saida.Add(new BlocoTermico(b.Tipo, EspacoDasPontas.ApararFim(linha)));
                        }

                        break;
                    }
            }
        }

        return saida;
    }

    private static (string Texto, bool ComVariavel) Preencher(string texto, IReadOnlyDictionary<string, string?> valores)
    {
        var comVariavel = false;
        var saida = Marcacao().Replace(texto, m =>
        {
            comVariavel = true;
            var nome = CatalogoTemplateOrcamento.Canonico(m.Groups[1].Value);
            if (nome is null || nome == CatalogoTemplateOrcamento.Itens)
            {
                return string.Empty;
            }

            return LimparTextoTermico(valores.GetValueOrDefault(nome) ?? string.Empty).Replace('\t', ' ');
        });
        return (saida, comVariavel);
    }

    private static bool EhItens(string bruto) => CatalogoTemplateOrcamento.Canonico(bruto) == CatalogoTemplateOrcamento.Itens;

    /// <summary>As entidades que a sanitização escreve (e as numéricas); a desconhecida fica como está.</summary>
    private static string Decodificar(string texto) => texto.IndexOf('&', StringComparison.Ordinal) < 0 ? texto : Entidade().Replace(texto, m =>
    {
        var c = m.Groups[1].Value;
        if (c[0] != '#')
        {
            return Entidades.GetValueOrDefault(c) ?? m.Value;
        }

        var hexa = c.Length > 1 && (c[1] == 'x' || c[1] == 'X');
        var n = hexa ? int.Parse(c[2..], NumberStyles.HexNumber, CultureInfo.InvariantCulture) : int.Parse(c[1..], CultureInfo.InvariantCulture);
        return n is > 0 and <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? char.ConvertFromUtf32(n) : m.Value;
    });

    /// <summary>
    /// O texto corrido: o espaço do HTML junto num só, sem as pontas (as do <c>trim</c> do JavaScript, em todo corte de
    /// ponta daqui: <see cref="EspacoDasPontas"/>), e o <c>&amp;nbsp;</c> como espaço comum.
    /// </summary>
    private static string Corrido(string texto) => EspacoDasPontas.Aparar(EspacoHtml().Replace(texto, " ")).Replace('\u00a0', ' ');

    /// <summary>O fim da marca (o <c>&gt;</c> fora das aspas dos atributos), ou -1 sem ele.</summary>
    private static int FimDaMarca(string html, int inicio)
    {
        char? aspas = null;
        for (var j = inicio + 1; j < html.Length; j++)
        {
            var c = html[j];
            if (aspas is { } a)
            {
                if (c == a)
                {
                    aspas = null;
                }
            }
            else if (c is '"' or '\'')
            {
                aspas = c;
            }
            else if (c == '>')
            {
                return j;
            }
        }

        return -1;
    }

    /// <summary>A conversão de um HTML (o estado da leitura; o mesmo passo a passo do shared).</summary>
    private sealed class Conversor(string html)
    {
        private readonly List<BlocoTermico> _blocos = [];
        private readonly StringBuilder _buffer = new();
        private readonly List<(bool Ordenada, int N)> _listas = [];
        private readonly List<string> _recuosItem = [];
        private readonly List<int> _abertos = [];
        private int _titulo;
        private int _pre;
        private string? _marcadorPendente;
        private List<string>? _linhaTabela;
        private StringBuilder? _celula;
        private int _aninhada;

        public List<BlocoTermico> Converter()
        {
            var i = 0;
            while (i < html.Length)
            {
                var lt = html.IndexOf('<', i);
                if (lt < 0)
                {
                    Texto(html[i..]);
                    break;
                }

                if (lt > i)
                {
                    Texto(html[i..lt]);
                }

                if (string.CompareOrdinal(html, lt, "<!--", 0, 4) == 0)
                {
                    var fimComentario = html.IndexOf("-->", lt + 4, StringComparison.Ordinal);
                    i = fimComentario < 0 ? html.Length : fimComentario + 3;
                    continue;
                }

                var m = Cabeca().Match(html, lt);
                if (!m.Success)
                {
                    if (lt + 1 < html.Length && html[lt + 1] is '!' or '?')
                    {
                        var fimDeclaracao = html.IndexOf('>', lt);
                        i = fimDeclaracao < 0 ? html.Length : fimDeclaracao + 1;
                    }
                    else
                    {
                        Texto("<");
                        i = lt + 1;
                    }

                    continue;
                }

                var fim = FimDaMarca(html, lt);
                if (fim < 0)
                {
                    // A marca sem fim (o HTML cortado): o resto sai fora, como no navegador.
                    break;
                }

                var nome = m.Groups[2].Value.ToLowerInvariant();
                var fechamento = m.Groups[1].Value == "/";
                i = fim + 1;
                if (!fechamento && SemTexto.Contains(nome))
                {
                    var f = new Regex($"</{nome}(?![a-zA-Z0-9])", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant).Match(html, i);
                    if (!f.Success)
                    {
                        break;
                    }

                    var fimFecha = FimDaMarca(html, f.Index);
                    i = fimFecha < 0 ? html.Length : fimFecha + 1;
                    continue;
                }

                Marca(nome, fechamento);
            }

            FecharLinhaTabela();
            Fechar();
            // A linha em branco do começo e do fim só gastaria papel.
            while (_blocos.Count > 0 && Branco(_blocos[0]))
            {
                _blocos.RemoveAt(0);
            }

            while (_blocos.Count > 0 && Branco(_blocos[^1]))
            {
                _blocos.RemoveAt(_blocos.Count - 1);
            }

            return _blocos;
        }

        private static bool Branco(BlocoTermico b) => b.Tipo == TipoBlocoTermico.Texto && b.Texto.Length == 0;

        private void Emitir(string texto)
        {
            var t = texto;
            if (_marcadorPendente is not null && t.Length > 0)
            {
                t = _marcadorPendente + t;
                _marcadorPendente = null;
            }
            else if (t.Length > 0 && _recuosItem.Count > 0)
            {
                t = _recuosItem[^1] + t;
            }

            var tipo = _titulo > 0 ? TipoBlocoTermico.Titulo : TipoBlocoTermico.Texto;
            if (t.Length == 0)
            {
                _blocos.Add(new BlocoTermico(TipoBlocoTermico.Texto));
                return;
            }

            var partes = new List<string?>();
            var ultimo = 0;
            foreach (Match m in Marcacao().Matches(t))
            {
                if (!EhItens(m.Groups[1].Value))
                {
                    continue;
                }

                partes.Add(t[ultimo..m.Index]);
                partes.Add(null);
                ultimo = m.Index + m.Length;
            }

            if (partes.Count == 0)
            {
                _blocos.Add(new BlocoTermico(tipo, t));
                return;
            }

            partes.Add(t[ultimo..]);
            foreach (var p in partes)
            {
                if (p is null)
                {
                    _blocos.Add(new BlocoTermico(TipoBlocoTermico.Itens));
                }
                else if (!EspacoDasPontas.EmBranco(p))
                {
                    _blocos.Add(new BlocoTermico(tipo, EspacoDasPontas.Aparar(p)));
                }
            }
        }

        /// <summary>Fecha a linha corrente; vazia, só sai com <paramref name="forcar"/> (o <c>br</c> e a quebra do <c>pre</c>).</summary>
        private void Fechar(bool forcar = false)
        {
            var bruto = _buffer.ToString();
            _buffer.Clear();
            var t = _pre > 0 ? EspacoDasPontas.ApararFim(bruto.Replace('\t', ' ').Replace('\u00a0', ' ')) : Corrido(bruto);
            if (t.Length > 0 || forcar)
            {
                Emitir(t);
            }
        }

        private void FecharLinhaTabela()
        {
            if (_celula is not null)
            {
                _linhaTabela?.Add(Corrido(_celula.ToString()));
                _celula = null;
                _aninhada = 0;
            }

            if (_linhaTabela is null)
            {
                return;
            }

            var celulas = _linhaTabela;
            _linhaTabela = null;
            Fechar();
            var cheias = celulas.Where(c => c.Length > 0).ToList();
            var comItens = celulas.Any(c => Marcacao().Matches(c).Any(m => EhItens(m.Groups[1].Value)));
            if (celulas.Count == 2 && cheias.Count > 0 && !comItens)
            {
                _blocos.Add(new BlocoTermico(TipoBlocoTermico.Colunas, celulas[0], celulas[1]));
            }
            else if (cheias.Count > 0)
            {
                Emitir(string.Join(' ', cheias));
            }
        }

        private void Texto(string bruto)
        {
            var d = Decodificar(bruto);
            if (_celula is not null)
            {
                _celula.Append(d);
                return;
            }

            if (_pre == 0)
            {
                _buffer.Append(d);
                return;
            }

            var linhas = d.Split('\n');
            for (var i = 0; i < linhas.Length; i++)
            {
                _buffer.Append(linhas[i]);
                if (i < linhas.Length - 1)
                {
                    Fechar(forcar: true);
                }
            }
        }

        private void Marca(string nome, bool fechamento)
        {
            if (_celula is not null)
            {
                MarcaNaCelula(nome, fechamento);
                return;
            }

            switch (nome)
            {
                case "br":
                    if (!fechamento)
                    {
                        Fechar(forcar: true);
                    }

                    return;
                case "p" or "h1" or "h2" or "h3" or "h4":
                    Fechar();
                    var titulo = nome != "p";
                    if (!fechamento)
                    {
                        if (titulo)
                        {
                            _titulo++;
                        }

                        _abertos.Add(_blocos.Count);
                    }
                    else
                    {
                        if (titulo && _titulo > 0)
                        {
                            _titulo--;
                        }

                        if (_abertos.Count > 0)
                        {
                            var antes = _abertos[^1];
                            _abertos.RemoveAt(_abertos.Count - 1);
                            if (antes == _blocos.Count)
                            {
                                _blocos.Add(new BlocoTermico(TipoBlocoTermico.Texto));
                            }
                        }
                    }

                    return;
                case "ul" or "ol":
                    Fechar();
                    if (!fechamento)
                    {
                        _listas.Add((nome == "ol", 0));
                    }
                    else if (_listas.Count > 0)
                    {
                        _listas.RemoveAt(_listas.Count - 1);
                    }

                    return;
                case "li":
                    {
                        Fechar();
                        _marcadorPendente = null;
                        if (fechamento)
                        {
                            if (_recuosItem.Count > 0)
                            {
                                _recuosItem.RemoveAt(_recuosItem.Count - 1);
                            }

                            return;
                        }

                        var recuo = new string(' ', 2 * (Math.Max(_listas.Count, 1) - 1));
                        string marcador;
                        if (_listas.Count > 0 && _listas[^1].Ordenada)
                        {
                            var n = _listas[^1].N + 1;
                            _listas[^1] = (true, n);
                            marcador = $"{n.ToString(CultureInfo.InvariantCulture)}. ";
                        }
                        else
                        {
                            marcador = "- ";
                        }

                        _marcadorPendente = recuo + marcador;
                        _recuosItem.Add(new string(' ', _marcadorPendente.Length));
                        return;
                    }

                case "blockquote":
                    Fechar();
                    return;
                case "hr":
                    Fechar();
                    if (!fechamento)
                    {
                        _blocos.Add(new BlocoTermico(TipoBlocoTermico.Separador));
                    }

                    return;
                case "pre":
                    Fechar();
                    _pre = fechamento ? Math.Max(0, _pre - 1) : _pre + 1;
                    return;
                case "table":
                    FecharLinhaTabela();
                    Fechar();
                    return;
                case "tr":
                    FecharLinhaTabela();
                    if (!fechamento)
                    {
                        Fechar();
                        _linhaTabela = [];
                    }

                    return;
                case "td" or "th":
                    if (fechamento)
                    {
                        return;
                    }

                    if (_linhaTabela is null)
                    {
                        Fechar();
                        _linhaTabela = [];
                    }

                    _celula = new StringBuilder();
                    return;
                default:
                    // thead, tbody, tfoot e as marcas de texto (negrito, link…): sem efeito na linha.
                    return;
            }
        }

        /// <summary>Dentro da célula tudo é texto corrido: a marca de bloco vira espaço, e a tabela aninhada fica na mesma célula.</summary>
        private void MarcaNaCelula(string nome, bool fechamento)
        {
            if (nome == "table")
            {
                if (!fechamento)
                {
                    _aninhada++;
                }
                else if (_aninhada > 0)
                {
                    _aninhada--;
                }
                else
                {
                    FecharLinhaTabela();
                    return;
                }

                _celula!.Append(' ');
                return;
            }

            if (_aninhada > 0)
            {
                _celula!.Append(' ');
                return;
            }

            if (nome is "td" or "th")
            {
                // A célula seguinte fecha a anterior (como no navegador).
                _linhaTabela?.Add(Corrido(_celula!.ToString()));
                _celula = fechamento ? null : new StringBuilder();
                return;
            }

            if (nome == "tr")
            {
                FecharLinhaTabela();
                if (!fechamento)
                {
                    _linhaTabela = [];
                }

                return;
            }

            _celula!.Append(' ');
        }
    }
}
