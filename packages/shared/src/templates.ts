/**
 * Templates de documentos (ERP 9.6, 9.10; MD 3.1.3; Fase 3, F3-B55; D251): o catálogo único de variáveis por tipo, o
 * formato definido pelo tipo, a renderização com escape e os contratos do CRUD `/templates-documentos`.
 *
 * - **Catálogo único:** cada tipo editável tem a lista das variáveis que aceita. Os nomes que o seed já gravou em todas
 *   as empresas (`{{orcamento.codigo}}`, `{{orcamento.itens}}`, `{{orcamento.total}}`, `{{venda.itens}}`,
 *   `{{configuracao.vendas.titulo_recibo}}`…) e os da ERP 9.6 (`{{orcamento.numero}}`, `{{itens}}`, `{{totais.*}}`) são
 *   **sinônimos** do mesmo valor (D251). Variável fora do catálogo do tipo é recusada ao gravar (422 com o nome).
 * - **Formato pelo tipo (D251):** recibo, vale e cupom são sempre `texto` (impressora térmica, editor de texto simples);
 *   os demais, `html` (editor de texto formatado). O HTML é sanitizado no servidor ao gravar (README da API › decisão
 *   282) e os valores entram sempre escapados aqui (`renderizarTemplate`).
 * - **Tipos editáveis:** os que têm template padrão no seed (`TEMPLATES_PADRAO` da API). Os outros (`ordem_servico`,
 *   `recibo_remessa_boleto` e as mensagens de WhatsApp) ganham o catálogo com a fase que os usa e até lá são recusados.
 */
import { z } from 'zod';
import { textoObrigatorio, textoOpcional, type MetadadosRegistro } from './campos.js';
import { dec, type Valor } from './decimal.js';
import { formatarCpfCnpj } from './pessoas.js';

/** Os tipos do `ck_templates_documentos_tipo` (MD 3.1.3); a ordem é a do esquema. */
export const TIPOS_TEMPLATE = [
  'orcamento_logado',
  'orcamento_nao_logado',
  'email_cliente',
  'recibo_remessa_boleto',
  'recibo_receber',
  'recibo_pagar',
  'recibo_venda',
  'impressao_venda',
  'cupom_cabecalho',
  'cupom_rodape',
  'vale_compra',
  'ordem_servico',
  'whatsapp_cupom',
  'whatsapp_orcamento',
  'whatsapp_cobranca',
  'whatsapp_pedido_pronto',
  'whatsapp_pesquisa',
] as const;
export type TipoTemplate = (typeof TIPOS_TEMPLATE)[number];

export const FORMATOS_TEMPLATE = ['html', 'texto'] as const;
export type FormatoTemplate = (typeof FORMATOS_TEMPLATE)[number];

/** Os tipos com catálogo (e template padrão no seed): os únicos gravados pelo CRUD nesta fase. */
export const TIPOS_TEMPLATE_EDITAVEIS = [
  'cupom_cabecalho',
  'cupom_rodape',
  'recibo_venda',
  'impressao_venda',
  'orcamento_logado',
  'orcamento_nao_logado',
  'email_cliente',
  'recibo_receber',
  'recibo_pagar',
  'vale_compra',
] as const satisfies readonly TipoTemplate[];
export type TipoTemplateEditavel = (typeof TIPOS_TEMPLATE_EDITAVEIS)[number];

export const tipoTemplateEditavel = (tipo: string): tipo is TipoTemplateEditavel =>
  (TIPOS_TEMPLATE_EDITAVEIS as readonly string[]).includes(tipo);

/** Impressora térmica (texto simples): recibo, vale e cupom (D251). */
const TIPOS_TEXTO: readonly TipoTemplate[] = [
  'recibo_venda',
  'vale_compra',
  'cupom_cabecalho',
  'cupom_rodape',
];

/** O formato que o tipo exige (D251): `texto` no recibo, no vale e no cupom; `html` nos demais. */
export const formatoDoTipo = (tipo: TipoTemplate): FormatoTemplate =>
  TIPOS_TEXTO.includes(tipo) ? 'texto' : 'html';

export const ROTULOS_TIPO_TEMPLATE: Record<TipoTemplate, string> = {
  orcamento_logado: 'Orçamento (impressão e envio)',
  orcamento_nao_logado: 'Orçamento (link público)',
  email_cliente: 'E-mail ao cliente',
  recibo_remessa_boleto: 'Recibo de remessa com boleto',
  recibo_receber: 'Recibo de contas a receber',
  recibo_pagar: 'Recibo de contas a pagar',
  recibo_venda: 'Recibo de venda (não fiscal)',
  impressao_venda: 'Impressão da venda',
  cupom_cabecalho: 'Cabeçalho do cupom',
  cupom_rodape: 'Rodapé do cupom',
  vale_compra: 'Vale compra',
  ordem_servico: 'Ordem de serviço',
  whatsapp_cupom: 'WhatsApp: cupom',
  whatsapp_orcamento: 'WhatsApp: orçamento',
  whatsapp_cobranca: 'WhatsApp: cobrança',
  whatsapp_pedido_pronto: 'WhatsApp: pedido pronto',
  whatsapp_pesquisa: 'WhatsApp: pesquisa',
};

// ---------------------------------------------------------------------------------------------------------------
// Catálogo de variáveis

/**
 * Uma variável do catálogo: o nome canônico (o que os `ValoresTemplate` trazem), os sinônimos aceitos no conteúdo, a
 * descrição da ajuda do editor e o exemplo da pré-visualização (nunca vazio: o teste do seed confere). `itens` é a
 * lista dos itens do documento (tabela no `html`, linhas no `texto`).
 */
export interface VariavelTemplate {
  nome: string;
  sinonimos?: readonly string[];
  descricao: string;
  exemplo: string;
  itens?: true;
}

const v = (
  nome: string,
  descricao: string,
  exemplo: string,
  extra: Partial<VariavelTemplate> = {},
): VariavelTemplate => ({ nome, descricao, exemplo, ...extra });

const EMPRESA: readonly VariavelTemplate[] = [
  v('empresa.razao_social', 'Razão social da empresa', 'GENESIS BEBIDAS EXEMPLO LTDA'),
  v('empresa.nome_fantasia', 'Nome fantasia da empresa', 'Genesis Bebidas'),
  v('empresa.cnpj', 'CNPJ da empresa', '11.222.333/0001-81'),
  v('empresa.telefone', 'Telefone da empresa', '(11) 3333-4444'),
  v('empresa.email', 'E-mail da empresa', 'contato@exemplo.com.br'),
];

const LOJA: readonly VariavelTemplate[] = [
  v('loja.nome', 'Nome da loja (cadastro)', 'Loja Centro'),
  v('loja.nome_fantasia', 'Nome fantasia da loja', 'Genesis Centro'),
  v('loja.razao_social', 'Razão social da loja', 'GENESIS BEBIDAS EXEMPLO LTDA'),
  v('loja.cnpj', 'CNPJ da loja', '11.222.333/0001-81'),
  v('loja.ie', 'Inscrição estadual da loja', '123.456.789.110'),
  v('loja.endereco', 'Endereço da loja', 'Rua das Flores, 100 - Centro - São Paulo/SP'),
  v('loja.telefone', 'Telefone da loja', '(11) 3333-5555'),
  v('loja.frase_rodape_cupom', 'Frase do rodapé do cupom (cadastro da loja)', 'Volte sempre!'),
];

/**
 * As variáveis que o `GET /templates-documentos/padrao` traz prontas em `valoresBase` (a empresa, a loja e as
 * configurações de vendas em vigor). A API devolve exatamente estas chaves (o tipo de `valoresBase` dela vem daqui),
 * e o teste do catálogo confere que, somadas ao `valoresDaVenda`, cobrem toda variável da venda.
 */
export const VARIAVEIS_BASE_TEMPLATE = [
  'empresa.razao_social',
  'empresa.nome_fantasia',
  'empresa.cnpj',
  'empresa.telefone',
  'empresa.email',
  'loja.nome',
  'loja.nome_fantasia',
  'loja.razao_social',
  'loja.cnpj',
  'loja.ie',
  'loja.endereco',
  'loja.telefone',
  'loja.frase_rodape_cupom',
  'configuracao.vendas.titulo_recibo',
  'configuracao.vendas.vale_rodape',
  'configuracao.vendas.vale_frase_bloqueio',
] as const;

export type VariavelBaseTemplate = (typeof VARIAVEIS_BASE_TEMPLATE)[number];

/** O cliente da venda: o nome e o CPF/CNPJ da nota (o `valoresDaVenda` preenche só esses dois). */
const CLIENTE_VENDA: readonly VariavelTemplate[] = [
  v('cliente.nome', 'Nome do cliente', 'Maria Exemplo'),
  v('cliente.documento', 'CPF ou CNPJ do cliente', '123.456.789-09'),
];

/** O cliente do orçamento e do e-mail, que vem do cadastro da pessoa (com o telefone e o e-mail). */
const CLIENTE: readonly VariavelTemplate[] = [
  ...CLIENTE_VENDA,
  v('cliente.telefone', 'Telefone do cliente', '(11) 99999-0000'),
  v('cliente.email', 'E-mail do cliente', 'maria@exemplo.com.br'),
];

const EXEMPLO_ITENS = 'Lista dos itens (código, descrição, quantidade, preço e total)';

const TOTAIS = (doc: 'venda' | 'orcamento'): VariavelTemplate[] => [
  v('totais.subtotal', 'Soma dos itens antes do desconto do total', 'R$ 120,00'),
  v('totais.desconto', 'Descontos (dos itens e do total)', 'R$ 10,00'),
  v('totais.acrescimo', 'Acréscimo', 'R$ 0,00'),
  v('totais.frete', 'Frete', 'R$ 5,00'),
  v(`${doc}.total`, 'Total a pagar', 'R$ 115,00', { sinonimos: ['totais.total'] }),
];

const VENDA: readonly VariavelTemplate[] = [
  v('venda.numero_exibicao', 'Número da venda (com o caixa)', '00-000123', { sinonimos: ['venda.numero'] }),
  v('venda.finalizada_em', 'Data e hora da venda', '28/12/2026 10:30', { sinonimos: ['venda.data'] }),
  v('venda.vendedor', 'Vendedor', 'João Vendedor'),
  v('venda.operador', 'Quem registrou a venda', 'Ana Operadora'),
  v('venda.pagamentos', 'Formas de pagamento e valores', 'Dinheiro R$ 115,00'),
  v('venda.observacoes', 'Observações da venda', 'Entregar no período da tarde'),
  v('venda.itens', EXEMPLO_ITENS, '(itens)', { sinonimos: ['itens'], itens: true }),
  ...TOTAIS('venda'),
  v('configuracao.vendas.titulo_recibo', 'Título do recibo (Configurações › Vendas)', 'COMPROVANTE DE VENDA'),
];

const ORCAMENTO: readonly VariavelTemplate[] = [
  v('orcamento.codigo', 'Número do orçamento', '1024', { sinonimos: ['orcamento.numero'] }),
  v('orcamento.data', 'Data do orçamento', '28/12/2026'),
  v('orcamento.validade', 'Validade do orçamento', '07/01/2027'),
  v('orcamento.vendedor', 'Vendedor', 'João Vendedor'),
  v('orcamento.observacoes', 'Observações do orçamento', 'Preços válidos para retirada na loja'),
  v('orcamento.itens', EXEMPLO_ITENS, '(itens)', { sinonimos: ['itens'], itens: true }),
  ...TOTAIS('orcamento'),
  v('condicoes_pagamento', 'Condições de pagamento', 'PIX ou cartão em até 3x'),
];

/**
 * O recibo de contas a receber e o de contas a pagar (ERP 9.7, 14.4): a pessoa, a conta, a parcela e a baixa. F4-B6:
 * a parcela, os juros, a multa, o desconto, o saldo restante, a forma e a conta corrente (o recibo do F4-B8 preenche
 * todas; os exemplos fecham entre si: 150,00 + 1,50 + 3,00 − 0,00 de pago abate 145,50 dos 150,00 e sobram 4,50).
 */
const FINANCEIRO: readonly VariavelTemplate[] = [
  v('pessoa.nome', 'Nome da pessoa (cliente ou fornecedor)', 'Maria Exemplo'),
  v('pessoa.documento', 'CPF ou CNPJ da pessoa', '123.456.789-09'),
  v('conta.descricao', 'Descrição da conta', 'Venda 00-000123'),
  v('parcela.numero', 'Parcela (número e total de parcelas)', '1/3'),
  v('parcela.vencimento', 'Vencimento da parcela', '10/12/2026'),
  v('parcela.valor', 'Valor da parcela', 'R$ 150,00'),
  v('parcela.saldo_restante', 'Saldo da parcela depois desta baixa', 'R$ 4,50'),
  v('baixa.valor', 'Valor recebido ou pago', 'R$ 150,00'),
  v('baixa.data', 'Data da baixa', '28/12/2026'),
  v('baixa.juros', 'Juros cobrados na baixa', 'R$ 1,50'),
  v('baixa.multa', 'Multa cobrada na baixa', 'R$ 3,00'),
  v('baixa.desconto', 'Desconto dado na baixa', 'R$ 0,00'),
  v('baixa.forma', 'Forma de pagamento da baixa', 'PIX'),
  v('baixa.conta_corrente', 'Conta corrente em que o dinheiro entrou ou de onde saiu', 'Caixa – Loja Centro'),
];

const VALE: readonly VariavelTemplate[] = [
  v('vale.codigo', 'Código do vale', 'VC123456'),
  v('vale.valor', 'Valor do vale', 'R$ 25,00'),
  v('vale.validade', 'Validade do vale', '28/03/2027'),
  v('vale.cliente', 'Cliente do vale', 'Maria Exemplo'),
  v('configuracao.vendas.vale_rodape', 'Rodapé do vale (Configurações › Vendas)', 'Válido em todas as lojas'),
  v(
    'configuracao.vendas.vale_frase_bloqueio',
    'Frase de bloqueio do vale (Configurações › Vendas)',
    'Não é válido como dinheiro',
  ),
];

/** O catálogo de cada tipo editável (o único lugar que diz o que um template pode usar). */
export const CATALOGO_VARIAVEIS_TEMPLATE: Record<TipoTemplateEditavel, readonly VariavelTemplate[]> = {
  cupom_cabecalho: [...EMPRESA, ...LOJA],
  cupom_rodape: [...EMPRESA, ...LOJA],
  recibo_venda: [...EMPRESA, ...LOJA, ...CLIENTE_VENDA, ...VENDA],
  impressao_venda: [...EMPRESA, ...LOJA, ...CLIENTE_VENDA, ...VENDA],
  orcamento_logado: [...EMPRESA, ...LOJA, ...CLIENTE, ...ORCAMENTO],
  orcamento_nao_logado: [...EMPRESA, ...LOJA, ...CLIENTE, ...ORCAMENTO],
  email_cliente: [
    ...EMPRESA,
    ...LOJA,
    ...CLIENTE,
    v('mensagem', 'Texto da mensagem (parcela, boleto, cobrança)', 'Segue o boleto da sua compra.'),
  ],
  recibo_receber: [...EMPRESA, ...LOJA, ...FINANCEIRO],
  recibo_pagar: [...EMPRESA, ...LOJA, ...FINANCEIRO],
  vale_compra: [...EMPRESA, ...LOJA, ...VALE],
};

/** Nome escrito no conteúdo (canônico ou sinônimo) → nome canônico, por tipo. */
const MAPA_NOMES = new Map<TipoTemplateEditavel, Map<string, string>>(
  TIPOS_TEMPLATE_EDITAVEIS.map((t) => {
    const m = new Map<string, string>();
    for (const x of CATALOGO_VARIAVEIS_TEMPLATE[t]) {
      m.set(x.nome, x.nome);
      for (const s of x.sinonimos ?? []) m.set(s, x.nome);
    }
    return [t, m];
  }),
);

/** O canônico do nome escrito no conteúdo, ou `null` fora do catálogo do tipo. */
export function nomeCanonicoVariavel(tipo: TipoTemplateEditavel, nome: string): string | null {
  return MAPA_NOMES.get(tipo)?.get(nome.trim()) ?? null;
}

/**
 * Toda marcação `{{…}}` do conteúdo, inclusive a malformada (`{{ nome errado }}`): o que está entre as chaves, sem os
 * espaços das pontas. A busca é a mesma da renderização, então nada passa na validação e some no papel.
 */
const MARCACAO = /\{\{([^{}]*)\}\}/g;

export function variaveisDoConteudo(conteudo: string): string[] {
  return [...new Set([...conteudo.matchAll(MARCACAO)].map((m) => m[1]!.trim()))];
}

/** As variáveis do conteúdo fora do catálogo do tipo (as que fazem a gravação ser recusada), na ordem em que aparecem. */
export function variaveisDesconhecidas(tipo: TipoTemplateEditavel, conteudo: string): string[] {
  return variaveisDoConteudo(conteudo).filter((n) => nomeCanonicoVariavel(tipo, n) === null);
}

// ---------------------------------------------------------------------------------------------------------------
// Renderização

/** Uma linha da lista de itens (`{{venda.itens}}`, `{{orcamento.itens}}`, `{{itens}}`): textos já formatados. */
export interface ItemTemplate {
  codigo: string;
  descricao: string;
  quantidade: string;
  unidade: string;
  precoUnitario: string;
  desconto: string;
  total: string;
}

/** Os valores de um documento: nome canônico → texto já formatado (`null` = vazio), mais a lista de itens. */
export interface ValoresTemplate {
  valores: Record<string, string | null | undefined>;
  itens?: readonly ItemTemplate[];
}

/** Escape de HTML (texto e atributo): o valor nunca vira marcação, venha de onde vier. */
export function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function itensHtml(itens: readonly ItemTemplate[]): string {
  const e = escaparHtml;
  const linhas = itens
    .map(
      (i) =>
        `<tr><td>${e(i.codigo)}</td><td>${e(i.descricao)}</td><td class="num">${e(i.quantidade)}</td>` +
        `<td>${e(i.unidade)}</td><td class="num">${e(i.precoUnitario)}</td><td class="num">${e(i.desconto)}</td>` +
        `<td class="num">${e(i.total)}</td></tr>`,
    )
    .join('');
  return (
    '<table class="itens"><thead><tr><th>Código</th><th>Descrição</th><th>Qtd.</th><th>Un.</th>' +
    `<th>Preço</th><th>Desconto</th><th>Total</th></tr></thead><tbody>${linhas}</tbody></table>`
  );
}

/** No texto (impressora térmica): a descrição numa linha e "quantidade x preço = total" na seguinte. */
function itensTexto(itens: readonly ItemTemplate[]): string {
  return itens
    .map(
      (i) => `${i.codigo} ${i.descricao}\n  ${i.quantidade} ${i.unidade} x ${i.precoUnitario} = ${i.total}`,
    )
    .join('\n');
}

/** Tira do texto da impressora térmica os caracteres de controle (um ESC viraria comando da impressora). */
export function limparTextoTermico(texto: string): string {
  // eslint-disable-next-line no-control-regex
  return texto.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
}

/**
 * Renderiza o template: cada `{{variável}}` (canônica ou sinônimo) vira o valor do documento, **escapado** no `html`
 * e sem caracteres de controle no `texto`; a lista de itens vira tabela no `html` e linhas no `texto`. Variável fora do
 * catálogo do tipo (um template antigo gravado à mão) ou sem valor sai vazia: nunca a marcação crua no papel.
 */
export function renderizarTemplate(
  tipo: TipoTemplateEditavel,
  conteudo: string,
  dados: ValoresTemplate,
  formato: FormatoTemplate = formatoDoTipo(tipo),
): string {
  const saida = conteudo.replace(MARCACAO, (_m, bruto: string) => {
    const nome = nomeCanonicoVariavel(tipo, bruto);
    if (!nome) return '';
    const def = CATALOGO_VARIAVEIS_TEMPLATE[tipo].find((x) => x.nome === nome)!;
    if (def.itens) {
      const itens = dados.itens ?? [];
      return formato === 'html' ? itensHtml(itens) : limparTextoTermico(itensTexto(itens));
    }
    const valor = dados.valores[nome] ?? '';
    return formato === 'html' ? escaparHtml(valor) : limparTextoTermico(valor);
  });
  return formato === 'texto' ? limparTextoTermico(saida) : saida;
}

/** As variáveis do conteúdo que ficariam vazias com estes valores (a lista de itens vazia conta como vazia). */
export function variaveisSemValor(
  tipo: TipoTemplateEditavel,
  conteudo: string,
  dados: ValoresTemplate,
): string[] {
  return variaveisDoConteudo(conteudo).filter((bruto) => {
    const nome = nomeCanonicoVariavel(tipo, bruto);
    if (!nome) return true;
    const def = CATALOGO_VARIAVEIS_TEMPLATE[tipo].find((x) => x.nome === nome)!;
    return def.itens ? !dados.itens?.length : !dados.valores[nome]?.trim();
  });
}

/** Os itens inventados da pré-visualização (nenhum dado real: o repositório é público). */
export const ITENS_EXEMPLO_TEMPLATE: readonly ItemTemplate[] = [
  {
    codigo: '101',
    descricao: 'CERVEJA EXEMPLO LATA 350ML',
    quantidade: '12',
    unidade: 'UN',
    precoUnitario: 'R$ 5,00',
    desconto: 'R$ 0,00',
    total: 'R$ 60,00',
  },
  {
    codigo: '205',
    descricao: 'CARVÃO EXEMPLO 3KG',
    quantidade: '2',
    unidade: 'PCT',
    precoUnitario: 'R$ 30,00',
    desconto: 'R$ 10,00',
    total: 'R$ 50,00',
  },
];

/** Os dados inventados da pré-visualização: o exemplo de cada variável de todos os catálogos, mais os itens. */
export const DADOS_EXEMPLO_TEMPLATE: ValoresTemplate = {
  valores: Object.fromEntries(
    TIPOS_TEMPLATE_EDITAVEIS.flatMap((t) => CATALOGO_VARIAVEIS_TEMPLATE[t].map((x) => [x.nome, x.exemplo])),
  ),
  itens: ITENS_EXEMPLO_TEMPLATE,
};

// ---------------------------------------------------------------------------------------------------------------
// Valores de uma venda (Imprimir da venda, ERP 15.4.2; recibo não fiscal, 9.10)

/** `R$ 1.234,56` a partir do texto do `numeric` (sem `Intl`, que usa espaço não separável). */
export function reaisTemplate(valor: Valor | null | undefined): string {
  const d = dec(valor);
  const [inteiro, centavos] = d.abs().toFixed(2).split('.') as [string, string];
  const milhar = inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${d.isNegative() && !d.isZero() ? '-' : ''}R$ ${milhar},${centavos}`;
}

/** Quantidade sem os zeros à direita, com vírgula (`12`, `1,5`, `0,375`). */
export function quantidadeTemplate(valor: Valor): string {
  return dec(valor).toString().replace('.', ',');
}

/** `dd/mm/aaaa hh:mm` no fuso dado (o da loja). */
export function dataHoraTemplate(iso: string | null | undefined, fuso = 'America/Sao_Paulo'): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: fuso })
    .format(d)
    .replace(',', '');
}

/** O que a venda precisa para virar valores de template (o `VendaDetalhe` tem tudo isto). */
export interface VendaParaTemplate {
  numeroExibicao: string;
  finalizadaEm: string | null;
  iniciadaEm: string;
  vendedorNome: string | null;
  operadorNome: string | null;
  clienteNome: string | null;
  nomeNota: string | null;
  cpfCnpjNota: string | null;
  observacao: string | null;
  subtotalBruto: string;
  descontoItens: string;
  descontoTotal: string;
  acrescimoTotal: string;
  total: string;
  /** O frete da venda do ERP (F3-B56); a venda do caixa não tem. */
  frete?: string | null;
  itens: ReadonlyArray<{
    produtoCodigo: number | null;
    descricao: string;
    quantidade: string;
    unidade: string;
    precoUnitario: string;
    descontoItem: string;
    descontoRateado: string;
    valorLiquido: string;
    cancelado: boolean;
  }>;
  pagamentos: ReadonlyArray<{ descricaoForma: string; valor: string; status?: string }>;
}

/**
 * Os valores da venda para o `impressao_venda` e o `recibo_venda`: os itens cancelados ficam fora, os valores saem
 * formatados (`R$`, quantidade com vírgula, data e hora no fuso da loja). A empresa, a loja e as configurações vêm de
 * `valoresBase` (o `GET /templates-documentos/padrao` já os traz).
 */
export function valoresDaVenda(
  venda: VendaParaTemplate,
  valoresBase: ValoresTemplate['valores'] = {},
  fuso?: string,
): ValoresTemplate {
  const itens = venda.itens.filter((i) => !i.cancelado);
  const desconto = dec(venda.descontoItens).plus(dec(venda.descontoTotal));
  return {
    valores: {
      ...valoresBase,
      'cliente.nome': venda.clienteNome ?? venda.nomeNota ?? valoresBase['cliente.nome'] ?? null,
      // O banco guarda só os dígitos (`ck_vendas_cpf_cnpj_nota`): sai formatado como o CNPJ da empresa e da loja.
      'cliente.documento': venda.cpfCnpjNota
        ? formatarCpfCnpj(venda.cpfCnpjNota)
        : (valoresBase['cliente.documento'] ?? null),
      'venda.numero_exibicao': venda.numeroExibicao,
      'venda.finalizada_em': dataHoraTemplate(venda.finalizadaEm ?? venda.iniciadaEm, fuso),
      'venda.vendedor': venda.vendedorNome,
      'venda.operador': venda.operadorNome,
      'venda.pagamentos': venda.pagamentos
        .filter((p) => p.status === undefined || p.status !== 'cancelado')
        .map((p) => `${p.descricaoForma} ${reaisTemplate(p.valor)}`)
        .join('; '),
      'venda.observacoes': venda.observacao,
      'totais.subtotal': reaisTemplate(venda.subtotalBruto),
      'totais.desconto': reaisTemplate(desconto),
      'totais.acrescimo': reaisTemplate(venda.acrescimoTotal),
      'totais.frete': reaisTemplate(venda.frete ?? 0),
      'venda.total': reaisTemplate(venda.total),
    },
    itens: itens.map((i) => ({
      codigo: i.produtoCodigo === null ? '' : String(i.produtoCodigo),
      descricao: i.descricao,
      quantidade: quantidadeTemplate(i.quantidade),
      unidade: i.unidade,
      precoUnitario: reaisTemplate(i.precoUnitario),
      desconto: reaisTemplate(dec(i.descontoItem).plus(dec(i.descontoRateado))),
      total: reaisTemplate(i.valorLiquido),
    })),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Valores de um orçamento (Imprimir/PDF do orçamento, ERP 15.1; F3-B61)

/** O que o orçamento precisa para virar valores de template (o `OrcamentoDetalhe` tem tudo isto). */
export interface OrcamentoParaTemplate {
  codigo: number;
  data: string;
  validoAte: string;
  vendedorNome: string | null;
  nome: string;
  pessoaDocumento: string | null;
  telefone: string | null;
  email: string | null;
  observacoes: string | null;
  condicoesPagamento: string | null;
  subtotalBruto: string;
  descontoValor: string;
  total: string;
  itens: ReadonlyArray<{
    produtoCodigo: number | null;
    descricao: string;
    quantidade: string;
    unidade: string;
    precoUnitario: string;
    descontoItem: string;
    valorTotal: string;
  }>;
}

const dataTemplate = (d: string) => d.slice(0, 10).split('-').reverse().join('/');

/**
 * Os valores do orçamento para o `orcamento_logado` (o Imprimir/PDF da ERP 15.1): o cliente (o nome digitado ou o do
 * cadastro, o documento formatado, o telefone e o e-mail), as datas, o vendedor, os itens na ordem gravada e os totais
 * (o desconto soma o dos itens e o do total; o orçamento não tem acréscimo nem frete). A empresa e a loja vêm de
 * `valoresBase` (o `GET /templates-documentos/padrao`).
 */
export function valoresDoOrcamento(
  o: OrcamentoParaTemplate,
  valoresBase: ValoresTemplate['valores'] = {},
): ValoresTemplate {
  const descontoItens = o.itens.reduce((t, i) => t.plus(dec(i.descontoItem)), dec(0));
  return {
    valores: {
      ...valoresBase,
      'cliente.nome': o.nome,
      'cliente.documento': o.pessoaDocumento ? formatarCpfCnpj(o.pessoaDocumento) : null,
      'cliente.telefone': o.telefone,
      'cliente.email': o.email,
      'orcamento.codigo': String(o.codigo),
      'orcamento.data': dataTemplate(o.data),
      'orcamento.validade': dataTemplate(o.validoAte),
      'orcamento.vendedor': o.vendedorNome,
      'orcamento.observacoes': o.observacoes,
      'totais.subtotal': reaisTemplate(o.subtotalBruto),
      'totais.desconto': reaisTemplate(descontoItens.plus(dec(o.descontoValor))),
      'totais.acrescimo': reaisTemplate(0),
      'totais.frete': reaisTemplate(0),
      'orcamento.total': reaisTemplate(o.total),
      condicoes_pagamento: o.condicoesPagamento,
    },
    itens: o.itens.map((i) => ({
      codigo: i.produtoCodigo === null ? '' : String(i.produtoCodigo),
      descricao: i.descricao,
      quantidade: quantidadeTemplate(i.quantidade),
      unidade: i.unidade,
      precoUnitario: reaisTemplate(i.precoUnitario),
      desconto: reaisTemplate(i.descontoItem),
      total: reaisTemplate(i.valorTotal),
    })),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Contratos do CRUD `/templates-documentos`

export const filtroTemplatesSchema = z.object({
  tipos: z
    .string()
    .optional()
    .transform((t) => (t ? t.split(',').filter(Boolean) : [...TIPOS_TEMPLATE_EDITAVEIS]))
    .pipe(z.array(z.enum(TIPOS_TEMPLATE_EDITAVEIS))),
});
export type FiltroTemplates = z.infer<typeof filtroTemplatesSchema>;

/** Tamanho máximo do conteúdo (o editor de texto formatado; um orçamento com logotipo em URL cabe folgado). */
export const MAX_CONTEUDO_TEMPLATE = 100_000;

const camposTemplate = {
  tipo: z.enum(TIPOS_TEMPLATE_EDITAVEIS, { error: 'Tipo de template sem uso nesta fase' }),
  nome: textoObrigatorio(60),
  descricao: textoOpcional(255),
  assunto: textoOpcional(150),
  formato: z.enum(FORMATOS_TEMPLATE),
  conteudo: z
    .string()
    .max(MAX_CONTEUDO_TEMPLATE, `No máximo ${MAX_CONTEUDO_TEMPLATE} caracteres`)
    .refine((c) => c.trim().length > 0, 'Campo obrigatório'),
  lojaId: z.uuid().nullable().default(null),
  padrao: z.boolean().default(false),
  ativo: z.boolean().default(true),
};

export const criarTemplateSchema = z.object(camposTemplate);
export type CriarTemplate = z.output<typeof criarTemplateSchema>;
export type CriarTemplateEntrada = z.input<typeof criarTemplateSchema>;
export const alterarTemplateSchema = z.object({ ...camposTemplate, versao: z.number().int() });
export type AlterarTemplate = z.output<typeof alterarTemplateSchema>;

export interface TemplateDocumentoResumo {
  id: string;
  tipo: TipoTemplateEditavel;
  nome: string;
  descricao: string | null;
  formato: FormatoTemplate;
  lojaId: string | null;
  /** `null` = todas as lojas. */
  lojaNome: string | null;
  padrao: boolean;
  ativo: boolean;
  versao: number;
}

export interface TemplateDocumentoDetalhe extends TemplateDocumentoResumo, MetadadosRegistro {
  assunto: string | null;
  conteudo: string;
}

/** `GET /templates-documentos/padrao`: o padrão em vigor para o tipo na loja, com os valores da empresa e da loja. */
export const consultaTemplatePadraoSchema = z.object({
  tipo: z.enum(TIPOS_TEMPLATE_EDITAVEIS),
  lojaId: z.uuid(),
});

export interface TemplatePadraoEmVigor {
  /** O padrão da loja, senão o de todas as lojas; `null` se a empresa não tem padrão do tipo. */
  template: TemplateDocumentoDetalhe | null;
  /** `empresa.*`, `loja.*` e `configuracao.*` já formatados, para somar aos valores do documento. */
  valoresBase: Record<string, string | null>;
  /** O fuso da loja, para a data e a hora do documento. */
  fuso: string;
  /**
   * O documento está em uso na loja (F3-B58): o `recibo_venda` só com `vendas.usa_recibo` ligada (o Imprimir da venda do
   * ERP sem documento fiscal oferece o recibo por ela); os demais tipos, sempre.
   */
  emUso: boolean;
}

/** `POST /templates-documentos/pre-visualizar`: o conteúdo sanitizado e renderizado com os dados de exemplo. */
export const preVisualizarTemplateSchema = z.object({
  tipo: z.enum(TIPOS_TEMPLATE_EDITAVEIS),
  conteudo: z.string().max(MAX_CONTEUDO_TEMPLATE),
  assunto: z.string().max(150).nullable().default(null),
});

export interface PreVisualizacaoTemplate {
  formato: FormatoTemplate;
  /** O resultado (HTML sanitizado ou texto simples) com os dados inventados. */
  conteudo: string;
  assunto: string | null;
  /** As variáveis fora do catálogo do tipo (a gravação as recusaria). */
  desconhecidas: string[];
  /**
   * O `orcamento_logado` como o caixa o imprime na térmica de 48 colunas (F3-B76; `previaTermicaOrcamento`), com os
   * mesmos dados inventados; `null` nos outros tipos (o caixa não os imprime pelo template).
   */
  termico: string | null;
}
