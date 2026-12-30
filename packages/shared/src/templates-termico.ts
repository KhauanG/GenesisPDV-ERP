/**
 * A versão em texto do template de orçamento para a impressora térmica do caixa (Fase 3, F3-B76; F3-Q51 = D294, padrão
 * (A); README da API › decisão 303): o `orcamento_logado` é HTML para a folha A4 do ERP (F3-B55), e o caixa não tem o
 * renderizador. Em vez de um segundo template para a loja manter, o HTML que ela já edita vira **blocos de texto** (título,
 * linha, duas colunas, separador e a lista dos itens), que o caixa imprime na bobina e o ERP mostra na pré-visualização.
 *
 * - **Um algoritmo, dois lados:** o PDV (C#, `GenesisPDV.Core.Templates.TemplateTermico`) faz a mesma conversão sobre o
 *   template do espelho; os vetores `testes/sync/orcamento.termico.vetores.json` são conferidos aqui e lá, com o
 *   catálogo das variáveis do orçamento e a formatação dos valores (`R$`, quantidade, datas).
 * - **Só as marcas que a sanitização do servidor deixa passar** (`templates-html.ts` da API) contam como estrutura: os
 *   parágrafos, títulos, listas, citação, linha, `pre` e as tabelas. As outras saem como texto corrido (o servidor também
 *   as tira mantendo o texto); `script`, `style` e afins saem inteiros.
 * - **A linha que tinha variável e ficou toda em branco sai do papel** (`{{orcamento.observacoes}}` sozinho num
 *   parágrafo, sem observação); a que tem texto fixo fica ("Obs.:" sem a observação), e a linha vazia escrita no
 *   template (o espaço entre blocos) também.
 * - **O padrão de fábrica** (o `orcamento_logado` do seed, nunca editado pela loja) é mais pobre que o layout simples do
 *   caixa (sem data, validade nem telefone): o caixa só usa o template que a loja personalizou
 *   (`CONTEUDO_PADRAO_FABRICA_ORCAMENTO`).
 */
import {
  CATALOGO_VARIAVEIS_TEMPLATE,
  limparTextoTermico,
  nomeCanonicoVariavel,
  type ItemTemplate,
  type TipoTemplateEditavel,
  type ValoresTemplate,
} from './templates.js';

/** Um bloco do template na térmica, com as variáveis ainda por preencher (a lista dos itens é só a posição dela). */
export type BlocoTermico =
  | { tipo: 'titulo'; texto: string }
  | { tipo: 'texto'; texto: string }
  | { tipo: 'colunas'; esquerda: string; direita: string }
  | { tipo: 'separador' }
  | { tipo: 'itens' };

/** O bloco já com os valores do documento (o que o caixa imprime). */
export type BlocoTermicoRenderizado =
  Exclude<BlocoTermico, { tipo: 'itens' }> | { tipo: 'itens'; itens: readonly ItemTemplate[] };

/**
 * O conteúdo do `orcamento_logado` que o seed grava em toda empresa (`TEMPLATES_PADRAO` da API; o teste do seed confere
 * que é este). Enquanto a loja não o edita, o caixa imprime o layout simples dele (mais completo); o PDV guarda a mesma
 * constante (`TemplateTermico.ConteudoPadraoFabrica`, conferida pelos vetores).
 */
export const CONTEUDO_PADRAO_FABRICA_ORCAMENTO =
  '<h1>Orçamento {{orcamento.codigo}}</h1><p>Cliente: {{cliente.nome}}</p>{{orcamento.itens}}<p>Total: {{orcamento.total}}</p>';

/** A frase fixa do fim do orçamento na térmica (a mesma do layout simples do caixa, `LayoutOrcamento.NaoFiscal`). */
export const NAO_FISCAL_ORCAMENTO_TERMICO = 'Documento não fiscal — não vale como venda';

/** O código do orçamento no código de barras do caixa (`ORC00321`; o campo da venda importa por ele, PDV 24.1). */
export const codigoBarrasOrcamento = (codigo: number | string): string =>
  `ORC${String(codigo).padStart(5, '0')}`;

// ---------------------------------------------------------------------------------------------------------------
// HTML → blocos

/** As marcas de bloco: as da sanitização do servidor (`templates-html.ts`); as outras são texto corrido. */
const TITULOS = new Set(['h1', 'h2', 'h3', 'h4']);
const CELULAS = new Set(['td', 'th']);
/** As marcas cujo conteúdo não é texto (as `nonTextTags` do `sanitize-html`): saem inteiras. */
const SEM_TEXTO = new Set(['script', 'style', 'textarea', 'option', 'noscript']);

/** Um `Map`, não um objeto: o `&constructor;` não acha o do protótipo. */
const ENTIDADES = new Map<string, string>([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', '\u00a0'],
]);

/** As entidades que a sanitização escreve (e as numéricas); a desconhecida fica como está. */
function decodificar(texto: string): string {
  return texto.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]+);/g, (m, c: string) => {
    if (c.startsWith('#')) {
      const n = c[1] === 'x' || c[1] === 'X' ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10);
      return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : m;
    }
    return ENTIDADES.get(c) ?? m;
  });
}

/** O espaço do HTML (o `&nbsp;` não conta: ele fica, e sai como espaço comum). */
const ESPACO_HTML = /[ \t\n\r\f]+/g;
const MARCACAO = /\{\{([^{}]*)\}\}/g;

/**
 * O texto corrido da linha: o espaço do HTML junto num só, sem as pontas, e o `&nbsp;` como espaço. Todo corte de ponta
 * daqui é o `trim`/`trimEnd` do JavaScript (com o U+FEFF, sem o U+0085), e o caixa corta o mesmo conjunto
 * (`EspacoDasPontas` do PDV), não o `Trim` do .NET.
 */
const corrido = (t: string) =>
  t
    .replace(ESPACO_HTML, ' ')
    .trim()
    .replace(/\u00a0/g, ' ');

const ehItens = (tipo: TipoTemplateEditavel, bruto: string): boolean => {
  const nome = nomeCanonicoVariavel(tipo, bruto);
  return !!nome && !!CATALOGO_VARIAVEIS_TEMPLATE[tipo].find((x) => x.nome === nome)?.itens;
};

/** O fim da marca (o `>` fora das aspas dos atributos), ou -1 sem ele. */
function fimDaMarca(html: string, inicio: number): number {
  let aspas: string | null = null;
  for (let j = inicio + 1; j < html.length; j++) {
    const c = html[j]!;
    if (aspas) {
      if (c === aspas) aspas = null;
    } else if (c === '"' || c === "'") aspas = c;
    else if (c === '>') return j;
  }
  return -1;
}

/**
 * Os blocos do template na térmica: cada parágrafo, título (h1..h4), item de lista ("- " ou "1. ", recuado no aninhado),
 * linha de `pre` e linha de tabela vira uma linha; o `<br>` quebra; o `<hr>` vira separador; a linha de tabela com duas
 * células vira duas colunas (o rótulo à esquerda, o valor à direita); a marca da lista de itens (`{{orcamento.itens}}`
 * e os sinônimos) vira o bloco dos itens; o parágrafo vazio vira uma linha em branco. As variáveis ficam no texto.
 */
export function blocosTermicos(tipo: TipoTemplateEditavel, html: string): BlocoTermico[] {
  const blocos: BlocoTermico[] = [];
  let buffer = '';
  let titulo = 0;
  let pre = 0;
  const listas: { ordenada: boolean; n: number }[] = [];
  /** O recuo da continuação de cada item de lista aberto (o tamanho do marcador). */
  const recuosItem: string[] = [];
  let marcadorPendente: string | null = null;
  /** Quantos blocos havia quando cada parágrafo ou título abriu (o vazio vira linha em branco). */
  const abertos: number[] = [];
  let linhaTabela: string[] | null = null;
  let celula: string | null = null;
  let aninhada = 0;

  const emitir = (texto: string) => {
    let t = texto;
    if (marcadorPendente !== null && t) {
      t = marcadorPendente + t;
      marcadorPendente = null;
    } else if (t && recuosItem.length) {
      t = recuosItem[recuosItem.length - 1]! + t;
    }
    const tipoLinha = titulo > 0 ? 'titulo' : 'texto';
    if (!t) {
      blocos.push({ tipo: 'texto', texto: '' });
      return;
    }
    const partes: (string | null)[] = [];
    let ultimo = 0;
    for (const m of t.matchAll(MARCACAO)) {
      if (!ehItens(tipo, m[1]!)) continue;
      partes.push(t.slice(ultimo, m.index));
      partes.push(null);
      ultimo = m.index + m[0].length;
    }
    if (!partes.length) {
      blocos.push({ tipo: tipoLinha, texto: t });
      return;
    }
    partes.push(t.slice(ultimo));
    for (const p of partes) {
      if (p === null) blocos.push({ tipo: 'itens' });
      else if (p.trim()) blocos.push({ tipo: tipoLinha, texto: p.trim() });
    }
  };

  /** Fecha a linha corrente; vazia, só sai com `forcar` (o `<br>` e a quebra do `pre`). */
  const fechar = (forcar = false) => {
    const t =
      pre > 0
        ? buffer
            .replace(/\t/g, ' ')
            .replace(/\u00a0/g, ' ')
            .trimEnd()
        : corrido(buffer);
    buffer = '';
    if (t || forcar) emitir(t);
  };

  const fecharLinhaTabela = () => {
    if (celula !== null) {
      linhaTabela?.push(corrido(celula));
      celula = null;
      aninhada = 0;
    }
    if (linhaTabela === null) return;
    const celulas = linhaTabela;
    linhaTabela = null;
    fechar();
    const cheias = celulas.filter((c) => c !== '');
    const comItens = celulas.some((c) => [...c.matchAll(MARCACAO)].some((m) => ehItens(tipo, m[1]!)));
    if (celulas.length === 2 && cheias.length && !comItens) {
      blocos.push({ tipo: 'colunas', esquerda: celulas[0]!, direita: celulas[1]! });
    } else if (cheias.length) emitir(cheias.join(' '));
  };

  const texto = (t: string) => {
    const d = decodificar(t);
    if (celula !== null) {
      celula += d;
      return;
    }
    if (pre === 0) {
      buffer += d;
      return;
    }
    const linhas = d.split('\n');
    linhas.forEach((l, i) => {
      buffer += l;
      if (i < linhas.length - 1) fechar(true);
    });
  };

  const marca = (nome: string, fechamento: boolean) => {
    if (celula !== null) {
      // Dentro da célula tudo é texto corrido: a marca de bloco vira espaço, e a tabela aninhada fica na mesma célula.
      if (nome === 'table') {
        if (!fechamento) aninhada++;
        else if (aninhada > 0) aninhada--;
        else {
          fecharLinhaTabela();
          return;
        }
        celula += ' ';
        return;
      }
      if (aninhada > 0) {
        celula += ' ';
        return;
      }
      if (CELULAS.has(nome)) {
        // A célula seguinte fecha a anterior (como no navegador).
        linhaTabela?.push(corrido(celula));
        celula = fechamento ? null : '';
        return;
      }
      if (nome === 'tr') {
        fecharLinhaTabela();
        if (!fechamento) linhaTabela = [];
        return;
      }
      celula += ' ';
      return;
    }
    switch (nome) {
      case 'br':
        if (!fechamento) fechar(true);
        return;
      case 'p':
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
        fechar();
        if (!fechamento) {
          if (TITULOS.has(nome)) titulo++;
          abertos.push(blocos.length);
        } else {
          if (TITULOS.has(nome) && titulo > 0) titulo--;
          const antes = abertos.pop();
          if (antes !== undefined && antes === blocos.length) blocos.push({ tipo: 'texto', texto: '' });
        }
        return;
      case 'ul':
      case 'ol':
        fechar();
        if (!fechamento) listas.push({ ordenada: nome === 'ol', n: 0 });
        else listas.pop();
        return;
      case 'li': {
        fechar();
        marcadorPendente = null;
        if (fechamento) {
          recuosItem.pop();
          return;
        }
        const lista = listas[listas.length - 1];
        const recuo = '  '.repeat(Math.max(listas.length, 1) - 1);
        const marcador = lista?.ordenada ? `${++lista.n}. ` : '- ';
        marcadorPendente = recuo + marcador;
        recuosItem.push(' '.repeat(marcadorPendente.length));
        return;
      }
      case 'blockquote':
        fechar();
        return;
      case 'hr':
        fechar();
        if (!fechamento) blocos.push({ tipo: 'separador' });
        return;
      case 'pre':
        fechar();
        pre = fechamento ? Math.max(0, pre - 1) : pre + 1;
        return;
      case 'table':
        fecharLinhaTabela();
        fechar();
        return;
      case 'tr':
        fecharLinhaTabela();
        if (!fechamento) {
          fechar();
          linhaTabela = [];
        }
        return;
      case 'td':
      case 'th':
        if (fechamento) return;
        if (linhaTabela === null) {
          fechar();
          linhaTabela = [];
        }
        celula = '';
        return;
      default:
        // thead, tbody, tfoot e as marcas de texto (negrito, link…): sem efeito na linha.
        return;
    }
  };

  const cabeca = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)/y;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      texto(html.slice(i));
      break;
    }
    if (lt > i) texto(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const fim = html.indexOf('-->', lt + 4);
      i = fim < 0 ? html.length : fim + 3;
      continue;
    }
    cabeca.lastIndex = lt;
    const m = cabeca.exec(html);
    if (!m) {
      if (html[lt + 1] === '!' || html[lt + 1] === '?') {
        const fim = html.indexOf('>', lt);
        i = fim < 0 ? html.length : fim + 1;
      } else {
        texto('<');
        i = lt + 1;
      }
      continue;
    }
    const fim = fimDaMarca(html, lt);
    if (fim < 0) {
      // A marca sem fim (o HTML cortado): o resto sai fora, como no navegador.
      break;
    }
    const nome = m[2]!.toLowerCase();
    const fechamento = m[1] === '/';
    i = fim + 1;
    if (!fechamento && SEM_TEXTO.has(nome)) {
      const fechaRe = new RegExp(`</${nome}(?![a-zA-Z0-9])`, 'gi');
      fechaRe.lastIndex = i;
      const f = fechaRe.exec(html);
      if (!f) break;
      const fimFecha = fimDaMarca(html, f.index);
      i = fimFecha < 0 ? html.length : fimFecha + 1;
      continue;
    }
    marca(nome, fechamento);
  }
  fecharLinhaTabela();
  fechar();
  // A linha em branco do começo e do fim só gastaria papel.
  const branco = (b: BlocoTermico) => b.tipo === 'texto' && b.texto === '';
  while (blocos.length && branco(blocos[0]!)) blocos.shift();
  while (blocos.length && branco(blocos[blocos.length - 1]!)) blocos.pop();
  return blocos;
}

// ---------------------------------------------------------------------------------------------------------------
// Blocos → valores

/** Troca as variáveis do texto (canônica ou sinônimo) pelos valores, sem caracteres de controle; diz se havia alguma. */
function preencher(
  tipo: TipoTemplateEditavel,
  texto: string,
  dados: ValoresTemplate,
): { texto: string; comVariavel: boolean } {
  let comVariavel = false;
  const saida = texto.replace(MARCACAO, (_m, bruto: string) => {
    comVariavel = true;
    const nome = nomeCanonicoVariavel(tipo, bruto);
    if (!nome || ehItens(tipo, bruto)) return '';
    return limparTextoTermico(dados.valores[nome] ?? '').replace(/\t/g, ' ');
  });
  return { texto: saida, comVariavel };
}

/**
 * Os blocos com os valores do documento: a variável sem valor (ou fora do catálogo) sai vazia; a linha que tinha variável
 * e ficou toda em branco sai do papel; o valor com quebras (a observação) vira várias linhas; nas duas colunas, a quebra
 * vira espaço; a lista dos itens leva os itens (sem itens, não sai).
 */
export function renderizarBlocosTermicos(
  tipo: TipoTemplateEditavel,
  blocos: readonly BlocoTermico[],
  dados: ValoresTemplate,
): BlocoTermicoRenderizado[] {
  const saida: BlocoTermicoRenderizado[] = [];
  for (const b of blocos) {
    switch (b.tipo) {
      case 'separador':
        saida.push(b);
        break;
      case 'itens':
        if (dados.itens?.length) saida.push({ tipo: 'itens', itens: dados.itens });
        break;
      case 'colunas': {
        const e = preencher(tipo, b.esquerda, dados);
        const d = preencher(tipo, b.direita, dados);
        const esquerda = e.texto.replace(/\n/g, ' ').trim();
        const direita = d.texto.replace(/\n/g, ' ').trim();
        if ((e.comVariavel || d.comVariavel) && !esquerda && !direita) break;
        saida.push({ tipo: 'colunas', esquerda, direita });
        break;
      }
      default: {
        const p = preencher(tipo, b.texto, dados);
        if (p.comVariavel && !p.texto.trim()) break;
        for (const linha of p.texto.split('\n')) saida.push({ tipo: b.tipo, texto: linha.trimEnd() });
      }
    }
  }
  return saida;
}

// ---------------------------------------------------------------------------------------------------------------
// Blocos → papel (a pré-visualização do ERP; o caixa faz o mesmo com o `ConstrutorEscPos`)

/** Partes de até `largura` caracteres, quebradas no último espaço (a palavra maior, no meio): o `Quebrar` do caixa. */
export function quebrarTermico(texto: string, largura: number): string[] {
  if (!texto) return [''];
  const partes: string[] = [];
  let resto = texto;
  while (resto.length > largura) {
    const corte = resto.lastIndexOf(' ', largura);
    if (corte <= 0 || !resto.slice(0, corte).trim()) {
      partes.push(resto.slice(0, largura));
      resto = resto.slice(largura);
      continue;
    }
    partes.push(resto.slice(0, corte).trimEnd());
    resto = resto.slice(corte + 1);
  }
  partes.push(resto);
  return partes;
}

/** Texto à esquerda e o valor encostado à direita (o `Colunado` do caixa). */
function colunado(esquerdaBruta: string, direita: string, colunas: number): string[] {
  let esquerda = esquerdaBruta;
  const linhas: string[] = [];
  const espaco = colunas - direita.length - 1;
  if (esquerda.length > espaco) {
    const partes = quebrarTermico(esquerda, colunas);
    linhas.push(...partes.slice(0, -1));
    esquerda = partes[partes.length - 1]!;
    if (esquerda.length > espaco) {
      linhas.push(esquerda);
      esquerda = '';
    }
  }
  linhas.push(...quebrarTermico(esquerda.padEnd(Math.max(0, colunas - direita.length)) + direita, colunas));
  return linhas;
}

const centro = (texto: string, colunas: number) =>
  quebrarTermico(texto, colunas).map(
    (p) => ' '.repeat(Math.max(0, Math.floor((colunas - p.length) / 2))) + p,
  );

/** As linhas de um item (o caixa imprime igual): o código e a descrição; "qtd un x preço" com o total; o desconto. */
export function linhasItemTermico(i: ItemTemplate, colunas: number): string[] {
  const linhas = quebrarTermico(`${i.codigo} ${i.descricao}`.trim(), colunas);
  linhas.push(...colunado(`  ${i.quantidade} ${i.unidade} x ${i.precoUnitario}`, i.total, colunas));
  if (temDescontoItem(i)) linhas.push(...colunado('  Desconto', `-${i.desconto.trim()}`, colunas));
  return linhas;
}

/** O desconto do item que sai no papel: preenchido e diferente de zero. */
export const temDescontoItem = (i: ItemTemplate): boolean =>
  !!i.desconto.trim() && i.desconto.trim() !== 'R$ 0,00';

/** Os blocos como sairiam na bobina de `colunas` (o título centralizado; o negrito não aparece no texto). */
export function textoTermico(blocos: readonly BlocoTermicoRenderizado[], colunas = 48): string {
  const linhas: string[] = [];
  for (const b of blocos) {
    switch (b.tipo) {
      case 'titulo':
        linhas.push(...centro(b.texto, colunas));
        break;
      case 'texto':
        linhas.push(...quebrarTermico(b.texto, colunas));
        break;
      case 'colunas':
        linhas.push(...colunado(b.esquerda, b.direita, colunas));
        break;
      case 'separador':
        linhas.push('-'.repeat(colunas));
        break;
      case 'itens':
        for (const i of b.itens) linhas.push(...linhasItemTermico(i, colunas));
        break;
    }
  }
  return linhas.join('\n');
}

/**
 * O orçamento como o caixa o imprime com o template (a pré-visualização da aba Orçamentos): os blocos e o fim fixo do
 * caixa (o separador, o código de barras `ORC…` que o campo da venda lê e o "Documento não fiscal").
 */
export function previaTermicaOrcamento(
  html: string,
  dados: ValoresTemplate,
  codigo: number | string,
  colunas = 48,
): string {
  const corpo = textoTermico(
    renderizarBlocosTermicos('orcamento_logado', blocosTermicos('orcamento_logado', html), dados),
    colunas,
  );
  const barras = codigoBarrasOrcamento(codigo);
  return [
    corpo,
    '-'.repeat(colunas),
    ...centro(`||||| ${barras} |||||`, colunas),
    '',
    ...centro(NAO_FISCAL_ORCAMENTO_TERMICO, colunas),
  ].join('\n');
}
