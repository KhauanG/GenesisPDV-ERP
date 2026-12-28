import sanitizeHtml from 'sanitize-html';

/**
 * Sanitização do HTML dos templates no servidor (F3-B55; README da API › decisão 282; D63): o que o editor de texto
 * formatado do ERP produz (parágrafos, títulos, negrito, listas, citações, linha e link) e as tabelas, sem atributo de
 * evento, estilo, script, imagem, formulário ou `iframe`. O que não está na lista sai com o conteúdo de texto mantido
 * (`<script>` e `<style>` saem inteiros). Link só `http`, `https` ou `mailto` escrito por extenso: o endereço relativo ou
 * com uma variável (`href="{{cliente.email}}"`) sai, porque o valor da variável decidiria o destino (`javascript:` no
 * cadastro do cliente). O resultado ainda passa pelo escape dos valores na renderização (`renderizarTemplate`).
 */
const OPCOES: sanitizeHtml.IOptions = {
  allowedTags: [
    'p',
    'br',
    'h1',
    'h2',
    'h3',
    'h4',
    'strong',
    'b',
    'em',
    'i',
    'u',
    's',
    'ul',
    'ol',
    'li',
    'blockquote',
    'hr',
    'a',
    'code',
    'pre',
    'span',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'th',
    'td',
  ],
  allowedAttributes: { a: ['href', 'target', 'rel'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: {},
  allowedSchemesAppliedToAttributes: ['href'],
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  transformTags: {
    a: (tagName, attribs) => {
      const href = (attribs.href ?? '').trim();
      const permitido = /^(https?:\/\/|mailto:)/i.test(href) && !href.includes('{{');
      const novos: Record<string, string> = {};
      if (permitido) novos.href = href;
      if (permitido && attribs.target === '_blank') {
        novos.target = '_blank';
        novos.rel = 'noopener noreferrer nofollow';
      }
      return { tagName, attribs: novos };
    },
    th: (tagName, attribs) => ({ tagName, attribs: inteiros(attribs) }),
    td: (tagName, attribs) => ({ tagName, attribs: inteiros(attribs) }),
  },
};

/** `colspan`/`rowspan` só com número (1 a 99). */
function inteiros(attribs: sanitizeHtml.Attributes): sanitizeHtml.Attributes {
  const r: sanitizeHtml.Attributes = {};
  for (const k of ['colspan', 'rowspan'] as const) {
    if (attribs[k] && /^[1-9]\d?$/.test(attribs[k])) r[k] = attribs[k];
  }
  return r;
}

export function sanitizarHtmlTemplate(html: string): string {
  return sanitizeHtml(html, OPCOES);
}
