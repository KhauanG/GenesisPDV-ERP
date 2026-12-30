/**
 * Templates de documentos (F3-B55; README da API › decisão 282): os templates padrão do seed passam no catálogo e na
 * sanitização sem mudar, e a sanitização tira o que executaria código (XSS).
 */
import {
  blocosTermicos,
  CONTEUDO_PADRAO_FABRICA_ORCAMENTO,
  DADOS_EXEMPLO_TEMPLATE,
  formatoDoTipo,
  renderizarTemplate,
  tipoTemplateEditavel,
  TIPOS_TEMPLATE_EDITAVEIS,
  variaveisDesconhecidas,
  variaveisSemValor,
} from '@genesis/shared';
import { describe, expect, it } from 'vitest';
import { TEMPLATES_PADRAO } from '../database/seed/dados/cadastros.js';
import { sanitizarHtmlTemplate } from './templates-html.js';

describe('templates padrão do seed', () => {
  it('um por tipo editável, inclusive o impressao_venda, no formato do tipo', () => {
    expect(TEMPLATES_PADRAO.map((t) => t.tipo).sort()).toEqual([...TIPOS_TEMPLATE_EDITAVEIS].sort());
    for (const t of TEMPLATES_PADRAO) {
      expect(tipoTemplateEditavel(t.tipo), t.tipo).toBe(true);
      if (!tipoTemplateEditavel(t.tipo)) continue;
      expect(t.formato, t.tipo).toBe(formatoDoTipo(t.tipo));
    }
  });

  it('renderizados sem variável desconhecida nem vazia', () => {
    for (const t of TEMPLATES_PADRAO) {
      if (!tipoTemplateEditavel(t.tipo)) continue;
      const textos = [t.conteudo, 'assunto' in t ? t.assunto : ''];
      for (const c of textos) {
        expect(variaveisDesconhecidas(t.tipo, c), t.tipo).toEqual([]);
        expect(variaveisSemValor(t.tipo, c, DADOS_EXEMPLO_TEMPLATE), t.tipo).toEqual([]);
        expect(renderizarTemplate(t.tipo, c, DADOS_EXEMPLO_TEMPLATE)).not.toContain('{{');
      }
    }
  });

  it('o orçamento do seed é o padrão de fábrica que o caixa reconhece (F3-B76)', () => {
    // O caixa imprime o layout simples enquanto o template for este (mais pobre que ele); mudou o seed, mude o shared e o
    // `TemplateTermico.ConteudoPadraoFabrica` do PDV juntos (os vetores conferem os dois).
    expect(TEMPLATES_PADRAO.find((t) => t.tipo === 'orcamento_logado')?.conteudo).toBe(
      CONTEUDO_PADRAO_FABRICA_ORCAMENTO,
    );
  });

  it('a sanitização não muda o que a térmica do caixa lê do HTML (F3-B76)', () => {
    // As marcas que a sanitização tira (div, h5, img…) a conversão já trata como texto corrido.
    const html =
      '<h1>A</h1><div>b <h5>c</h5></div><p>d<br>e</p><ul><li>f</li></ul><table><tr><td>g</td><td>h</td></tr></table><hr><img src="x">';
    expect(blocosTermicos('orcamento_logado', sanitizarHtmlTemplate(html))).toEqual(
      blocosTermicos('orcamento_logado', html),
    );
  });

  it('o HTML do seed passa pela sanitização sem mudar', () => {
    for (const t of TEMPLATES_PADRAO) {
      if (t.formato === 'html') expect(sanitizarHtmlTemplate(t.conteudo), t.tipo).toBe(t.conteudo);
    }
  });
});

describe('sanitização do HTML (XSS)', () => {
  it('tira <script>, <style> e o conteúdo deles', () => {
    expect(sanitizarHtmlTemplate('<p>a</p><script>alert(1)</script><style>p{}</style>')).toBe('<p>a</p>');
  });

  it('tira atributos de evento e a imagem', () => {
    const r = sanitizarHtmlTemplate('<p onclick="x()">a<img src=x onerror="alert(1)"></p>');
    expect(r).toBe('<p>a</p>');
  });

  it('tira o link javascript:, data: e o relativo, e o que tem variável no endereço', () => {
    expect(sanitizarHtmlTemplate('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>');
    expect(sanitizarHtmlTemplate('<a href="JaVaScRiPt:alert(1)">x</a>')).toBe('<a>x</a>');
    expect(sanitizarHtmlTemplate('<a href="data:text/html,oi">x</a>')).toBe('<a>x</a>');
    expect(sanitizarHtmlTemplate('<a href="/sair">x</a>')).toBe('<a>x</a>');
    expect(sanitizarHtmlTemplate('<a href="{{cliente.email}}">x</a>')).toBe('<a>x</a>');
    expect(sanitizarHtmlTemplate('<a href="https://exemplo.com/{{x}}">x</a>')).toBe('<a>x</a>');
  });

  it('mantém o link https com target seguro, as tabelas e as variáveis do texto', () => {
    expect(sanitizarHtmlTemplate('<a href="https://exemplo.com" target="_blank" onclick="x">x</a>')).toBe(
      '<a href="https://exemplo.com" target="_blank" rel="noopener noreferrer nofollow">x</a>',
    );
    expect(sanitizarHtmlTemplate('<table><tr><td colspan="2" style="x">{{itens}}</td></tr></table>')).toBe(
      '<table><tr><td colspan="2">{{itens}}</td></tr></table>',
    );
  });

  it('tira iframe, form, svg e o comentário condicional', () => {
    const r = sanitizarHtmlTemplate(
      '<iframe src="https://x"></iframe><form action="x"><input></form><svg onload="x()"></svg><!--[if IE]><script>x</script><![endif]-->ok',
    );
    expect(r).toBe('ok');
  });
});
