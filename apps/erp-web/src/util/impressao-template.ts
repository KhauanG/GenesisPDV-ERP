import {
  escaparHtml,
  renderizarTemplate,
  type FormatoTemplate,
  type TemplatePadraoEmVigor,
  type TipoTemplateEditavel,
  type ValoresTemplate,
} from '@genesis/shared';
import { apiErp } from '../api/clientes';

/**
 * Impressão pelos templates de documentos (ERP 9.6, 9.10, 15.4.2; F3-B55; README do ERP › decisão 127): o Imprimir da
 * venda (`impressao_venda`), o recibo (`recibo_venda`) e o orçamento (`orcamento_logado`) usam o template padrão em
 * vigor na loja (`GET /templates-documentos/padrao`: o da loja, senão o de todas), com os valores da empresa e da loja
 * que a API manda e os do documento (`valoresDaVenda` do shared). O HTML gravado já foi sanitizado na API e os valores
 * entram escapados; a janela de impressão ainda leva uma CSP que não deixa rodar script nenhum.
 */

/** CSP da janela de impressão e da pré-visualização: sem script, sem rede; só o estilo embutido e imagem `data:`. */
export const CSP_DOCUMENTO =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

const ESTILO_HTML = `body{font-family:Arial,Helvetica,sans-serif;font-size:13px;margin:12mm;color:#000}
h1{font-size:20px}h2{font-size:16px}table.itens{width:100%;border-collapse:collapse;margin:8px 0}
table.itens th,table.itens td{border:1px solid #999;padding:3px 5px;text-align:left}
table.itens td.num{text-align:right}`;
const ESTILO_TEXTO =
  'body{font-family:monospace;width:72mm;margin:4mm auto;font-size:12px}pre{white-space:pre-wrap;margin:0;font:inherit}';

/** O documento completo (com a CSP e o estilo) de um conteúdo já renderizado. */
export function documentoImpressao(titulo: string, formato: FormatoTemplate, conteudo: string): string {
  const corpo = formato === 'html' ? conteudo : `<pre>${escaparHtml(conteudo)}</pre>`;
  return (
    `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CSP_DOCUMENTO}">` +
    `<title>${escaparHtml(titulo)}</title><style>${formato === 'html' ? ESTILO_HTML : ESTILO_TEXTO}</style>` +
    `</head><body>${corpo}</body></html>`
  );
}

/** Lê o padrão em vigor do tipo na loja; `template` nulo = a empresa não tem padrão do tipo. */
export function carregarTemplatePadrao(tipo: TipoTemplateEditavel, lojaId: string) {
  const q = new URLSearchParams({ tipo, lojaId });
  return apiErp.get<TemplatePadraoEmVigor>(`/templates-documentos/padrao?${q.toString()}`);
}

/** Renderiza o padrão com os valores do documento (montados a partir da base da empresa e da loja). */
export function renderizarPadrao(
  padrao: TemplatePadraoEmVigor,
  montar: (valoresBase: TemplatePadraoEmVigor['valoresBase'], fuso: string) => ValoresTemplate,
): { formato: FormatoTemplate; conteudo: string } | null {
  if (!padrao.template) return null;
  const { tipo, formato, conteudo } = padrao.template;
  return {
    formato,
    conteudo: renderizarTemplate(tipo, conteudo, montar(padrao.valoresBase, padrao.fuso), formato),
  };
}

/**
 * Abre a janela de impressão do navegador com o documento e a fecha depois. `false` quando o navegador bloqueou a
 * janela (pop-up), para a tela avisar.
 */
export function imprimirDocumento(titulo: string, formato: FormatoTemplate, conteudo: string): boolean {
  const janela = window.open(
    '',
    '_blank',
    formato === 'texto' ? 'width=420,height=600' : 'width=900,height=700',
  );
  if (!janela) return false;
  janela.document.write(documentoImpressao(titulo, formato, conteudo));
  janela.document.close();
  janela.focus();
  janela.print();
  janela.close();
  return true;
}
