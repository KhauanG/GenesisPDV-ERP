/**
 * Importação de produtos e clientes por planilha (ERP 8.5, 8.6, 23 questão 14): o layout é o da nossa exportação
 * ("ida e volta") e cada coluna também aceita os nomes usados pelas exportações/relatórios do Nuvem3 (cabeçalhos
 * comparados sem acento, caixa, espaços e pontuação). Colunas desconhecidas são ignoradas e listadas na prévia. As
 * **contas em aberto** do sistema anterior (Fase 4, F4-B11; F4-Q14 = D307; roadmap 15.2) entram pelo modelo do Genesis
 * (`COLUNAS_IMPORTACAO_CONTAS`): uma linha é uma conta a pagar ou a receber de uma parcela.
 */
import { z } from 'zod';
import { dec } from './decimal.js';
import { dataContagemSchema } from './estoque.js';

export const TIPOS_IMPORTACAO = ['produtos', 'clientes', 'contas'] as const;
export type TipoImportacao = (typeof TIPOS_IMPORTACAO)[number];

/** Limite do arquivo (ERP 8.6: ≤ 10 MB) e de linhas por planilha. */
export const LIMITE_ARQUIVO_IMPORTACAO = 10 * 1024 * 1024;
export const LIMITE_LINHAS_IMPORTACAO = 50_000;
/** Linhas devolvidas na prévia (o resumo conta todas). */
export const LIMITE_LINHAS_PREVIA = 1_000;

export interface ColunaImportacao {
  /** Nome no nosso layout (8.5). */
  chave: string;
  rotulo: string;
  /** Outros cabeçalhos aceitos (Nuvem3, variações comuns). */
  aliases: readonly string[];
}

/**
 * **Mapeamento provisório do Nuvem3** (F2-Q14 = roadmap §16, D66: vale a recomendação (b), sem resposta explícita do
 * dono; README da API › decisões 95, 104 e 186). O único ponto do que ainda não foi validado com uma exportação real do
 * Nuvem3: a coluna da balança (`UsaBalancaEtiquetadoraStr`, que veio vazia na planilha real) e o combo ("grupo de
 * itens", que entra pela nossa coluna `composicao`). Quando os arquivos reais chegarem, só este objeto (os cabeçalhos,
 * os textos aceitos e o formato da composição) muda: a análise da importação (`lerBalancaPlanilha`,
 * `lerComposicao`), o reconhecimento das colunas e a exportação de ida e volta leem daqui.
 */
export const MAPEAMENTO_PROVISORIO_NUVEM3 = {
  balanca: {
    /** Cabeçalhos aceitos além de `balanca`/`Balança` (o nome do Nuvem3 e variações). */
    aliases: [
      'usabalancaetiquetadorastr',
      'usabalancaetiquetadora',
      'usa balanca etiquetadora',
      'balanca etiquetadora',
      'tipo balanca',
    ],
    /** Textos (comparados sem acento, caixa e pontuação) de cada tipo; o afirmativo genérico (`Sim`, `S`) = `peso`. */
    peso: ['peso', 'pesavel', 'pesado', 'kg', 'balanca'],
    unidade: ['unidade', 'unitario', 'un', 'porunidade'],
    naoUsa: ['naousa', 'nenhum', 'nenhuma'],
    /** O que a nossa exportação escreve (e a leitura acima reconhece): a ida e volta. */
    rotulos: { nao_usa: 'Não usa', peso: 'Peso', unidade: 'Unidade' },
  },
  composicao: {
    /** Cabeçalhos aceitos além de `composicao`/`Composição (combo)` ("grupo de itens" do Nuvem3, ERP 8.2.17). */
    aliases: ['componentes', 'itens do grupo', 'grupo de itens', 'itens do combo', 'composicao do combo'],
    /** Nomes do tipo que viram Combo / kit na coluna `tipo` (decisão 1 do dono: "grupo de itens" = combo). */
    tiposCombo: ['combo', 'kit', 'grupo de itens'],
    /** Separadores das posições: `código*qtd [rótulo] | código*qtd`. */
    separadores: /[|;\n]+/,
  },
} as const;

/** Layout de produtos (8.5) + nomes do Nuvem3 (Estoque Atual, Movimentação, cadastro). */
export const COLUNAS_IMPORTACAO_PRODUTOS: readonly ColunaImportacao[] = [
  { chave: 'id', rotulo: 'Id (UUID)', aliases: ['uuid', 'idproduto_uuid'] },
  { chave: 'codigo', rotulo: 'Código', aliases: ['id produto', 'idproduto', 'cod produto', 'cod', 'cód.'] },
  {
    chave: 'codigo_interno',
    rotulo: 'Código interno',
    aliases: [
      'codigointerno',
      'ref interna',
      'ref. interna',
      'referencia interna',
      'referencia',
      'cod interno',
    ],
  },
  {
    chave: 'ean',
    rotulo: 'EAN',
    aliases: ['codigo de barras', 'cod barras', 'cod. barras', 'codigobarras', 'gtin', 'ean13', 'barras'],
  },
  { chave: 'nome', rotulo: 'Nome', aliases: ['produto', 'nomeproduto', 'descricao', 'nome produto'] },
  { chave: 'tipo', rotulo: 'Tipo', aliases: ['tipo produto', 'tipoproduto'] },
  {
    chave: 'unidade',
    rotulo: 'Unidade',
    aliases: ['sigla', 'un', 'und', 'unidade medida', 'unidade de medida'],
  },
  { chave: 'ativo', rotulo: 'Ativo', aliases: ['situacao', 'status'] },
  { chave: 'marca', rotulo: 'Marca', aliases: ['nome marca', 'fabricante'] },
  { chave: 'categoria', rotulo: 'Categoria', aliases: ['departamento', 'categorias', 'grupo', 'secao'] },
  {
    chave: 'preco_custo',
    rotulo: 'Preço de custo',
    aliases: ['custo', 'preco custo', 'preço custo', 'precocusto', 'valor custo'],
  },
  { chave: 'markup_pct', rotulo: 'Markup %', aliases: ['markup', 'markup %', 'margem markup'] },
  {
    chave: 'preco_venda',
    rotulo: 'Preço de venda',
    aliases: [
      'venda',
      'preco',
      'preço',
      'preco venda',
      'preço venda',
      'precovenda',
      'valor venda',
      'preco varejo',
    ],
  },
  {
    chave: 'preco_atacado',
    rotulo: 'Preço de atacado',
    aliases: ['atacado', 'preco atacado', 'precoatacado'],
  },
  {
    chave: 'qtd_minima_atacado',
    rotulo: 'Qtd. mínima atacado',
    aliases: ['qtd atacado', 'quantidade atacado', 'qtd minima atacado'],
  },
  { chave: 'preco_promocional', rotulo: 'Preço promocional', aliases: ['promocional', 'preco promocao'] },
  { chave: 'preco_menu_digital', rotulo: 'Preço menu digital', aliases: ['menu digital'] },
  { chave: 'preco_ifood', rotulo: 'Preço iFood', aliases: ['ifood', 'preco ifood'] },
  { chave: 'preco_parcelado', rotulo: 'Preço parcelado', aliases: ['parcelado'] },
  { chave: 'preco_loja', rotulo: 'Preço da loja', aliases: ['preco loja', 'venda loja'] },
  {
    chave: 'estoque_minimo',
    rotulo: 'Estoque mínimo',
    aliases: ['est minimo', 'est. minimo', 'est. mínimo', 'minimo', 'estoqueminimo'],
  },
  {
    chave: 'estoque_atual',
    rotulo: 'Estoque atual',
    aliases: ['est atual', 'est. atual', 'estoque', 'saldo', 'estoqueatual', 'qtd estoque', 'quantidade'],
  },
  { chave: 'ncm', rotulo: 'NCM', aliases: ['codigo ncm', 'ncm/sh'] },
  { chave: 'cest', rotulo: 'CEST', aliases: ['codigo cest'] },
  {
    chave: 'cfop_venda_estado',
    rotulo: 'CFOP (no estado)',
    aliases: ['cfop', 'cfop venda', 'cfop estadual'],
  },
  {
    chave: 'icms_situacao',
    rotulo: 'CST/CSOSN do ICMS',
    aliases: ['cst', 'csosn', 'cst icms', 'situacao tributaria', 'cst/csosn'],
  },
  { chave: 'icms_origem', rotulo: 'Origem', aliases: ['origem', 'origem mercadoria'] },
  { chave: 'icms_aliquota', rotulo: 'Alíquota do ICMS', aliases: ['aliquota icms', 'icms', 'aliquota'] },
  { chave: 'pis_situacao', rotulo: 'CST do PIS', aliases: ['cst pis', 'pis'] },
  { chave: 'cofins_situacao', rotulo: 'CST da COFINS', aliases: ['cst cofins', 'cofins'] },
  { chave: 'ipi_situacao', rotulo: 'CST do IPI', aliases: ['cst ipi', 'ipi'] },
  { chave: 'localizacao', rotulo: 'Localização', aliases: ['local', 'prateleira'] },
  { chave: 'peso_g', rotulo: 'Peso (g)', aliases: ['peso', 'peso bruto'] },
  { chave: 'descricao_curta', rotulo: 'Descrição curta', aliases: ['nome cupom', 'descricao cupom'] },
  {
    // Combo / kit ("grupo de itens" do Nuvem3, ERP 8.2.17): `código*qtd [rótulo]` separados por `|` ou `;`.
    chave: 'composicao',
    rotulo: 'Composição (combo)',
    aliases: MAPEAMENTO_PROVISORIO_NUVEM3.composicao.aliases,
  },
  // Colunas de edição em massa do Nuvem3 ("Exportar/Importar produtos"): `Excluir` marca o item para exclusão (aqui:
  // inativação), `UsaNoMenuDigital` e `UsaBalancaEtiquetadoraStr` ligam o menu digital e a balança.
  { chave: 'excluir', rotulo: 'Excluir', aliases: ['excluido', 'remover', 'inativar'] },
  {
    chave: 'usa_menu_digital',
    rotulo: 'Usa no menu digital',
    aliases: ['usanomenudigital', 'usa menu digital', 'exibe menu digital'],
  },
  {
    chave: 'balanca',
    rotulo: 'Balança',
    aliases: MAPEAMENTO_PROVISORIO_NUVEM3.balanca.aliases,
  },
];

/**
 * Colunas conhecidas do Nuvem3 sem campo equivalente no GenesisPDV: continuam ignoradas, mas a prévia diz o motivo
 * (cabeçalho normalizado → explicação).
 */
export const COLUNAS_SEM_EQUIVALENTE: Record<TipoImportacao, Record<string, string>> = {
  produtos: {
    precopj:
      'sem equivalente no GenesisPDV: não há preço para pessoa jurídica; use preço de atacado ou grupo de preço',
  },
  // O número do cliente no Nuvem3 é outra numeração: lido como o código daqui, trocava o cadastro de duas pessoas.
  clientes: Object.fromEntries(
    ['idpessoa', 'codcliente', 'idcliente'].map((c) => [
      c,
      'é o número do cliente no outro sistema, não o código do GenesisPDV; o cliente é achado pelo Id ou pelo CPF/CNPJ',
    ]),
  ),
  contas: Object.fromEntries(
    ['idpessoa', 'codcliente', 'idcliente', 'codigo', 'codigocliente'].map((c) => [
      c,
      'é o número da pessoa no outro sistema; a pessoa da conta é achada só pelo CPF/CNPJ',
    ]),
  ),
};

/** Layout de clientes (8.5) + nomes do Nuvem3. */
export const COLUNAS_IMPORTACAO_CLIENTES: readonly ColunaImportacao[] = [
  { chave: 'id', rotulo: 'Id (UUID)', aliases: ['uuid'] },
  { chave: 'codigo', rotulo: 'Código', aliases: ['cod'] },
  { chave: 'tipo', rotulo: 'Tipo (PF/PJ)', aliases: ['pessoa', 'tipo pessoa', 'fisica/juridica'] },
  { chave: 'nome', rotulo: 'Nome', aliases: ['razao social', 'nome/razao social', 'cliente', 'pessoavenda'] },
  { chave: 'apelido', rotulo: 'Apelido', aliases: ['nome fantasia', 'fantasia'] },
  { chave: 'cpf_cnpj', rotulo: 'CPF/CNPJ', aliases: ['cpf', 'cnpj', 'documento', 'cpfcnpj'] },
  { chave: 'rg_ie', rotulo: 'RG/IE', aliases: ['rg', 'ie', 'inscricao estadual'] },
  { chave: 'nascimento', rotulo: 'Nascimento', aliases: ['data nascimento', 'dt nascimento', 'aniversario'] },
  { chave: 'telefone', rotulo: 'Telefone', aliases: ['fone', 'celular', 'telefone principal', 'whatsapp'] },
  { chave: 'email', rotulo: 'E-mail', aliases: ['e-mail', 'email principal'] },
  { chave: 'cep', rotulo: 'CEP', aliases: [] },
  { chave: 'logradouro', rotulo: 'Logradouro', aliases: ['endereco', 'rua'] },
  { chave: 'numero', rotulo: 'Número', aliases: ['nro', 'num', 'no'] },
  { chave: 'complemento', rotulo: 'Complemento', aliases: [] },
  { chave: 'bairro', rotulo: 'Bairro', aliases: [] },
  { chave: 'cidade', rotulo: 'Cidade', aliases: ['municipio'] },
  { chave: 'uf', rotulo: 'UF', aliases: ['estado'] },
  {
    chave: 'limite_compras',
    rotulo: 'Limite de compras',
    aliases: ['limite', 'limite credito', 'limite de credito'],
  },
  { chave: 'categorias', rotulo: 'Categorias', aliases: ['categoria'] },
];

/**
 * Modelo das contas em aberto (F4-B11; F4-Q14 = D307): **uma linha = uma conta de uma parcela**, da pessoa achada pelo
 * CPF/CNPJ (nunca criada aqui). Obrigatórias: tipo, CPF/CNPJ, vencimento e valor; a loja vem da coluna ou da escolhida na
 * tela; o plano (pela chave do sistema, pelo código ou pelo nome) e a forma (pelo nome) têm padrão; o valor já pago
 * entra como baixa da importação, sem dinheiro na conta corrente. O nome da pessoa só confere o cadastro achado.
 */
export const COLUNAS_IMPORTACAO_CONTAS: readonly ColunaImportacao[] = [
  {
    chave: 'tipo',
    rotulo: 'Tipo (pagar/receber)',
    aliases: ['tipo', 'natureza', 'pagar/receber', 'tipo conta'],
  },
  {
    chave: 'cpf_cnpj',
    rotulo: 'CPF/CNPJ',
    aliases: ['cpf', 'cnpj', 'cpfcnpj', 'cpf/cnpj da pessoa', 'cpf/cnpj do cliente', 'documento da pessoa'],
  },
  {
    chave: 'nome',
    rotulo: 'Nome',
    aliases: ['pessoa', 'cliente', 'fornecedor', 'razao social', 'nome/razao social'],
  },
  {
    chave: 'documento',
    rotulo: 'Documento',
    aliases: ['nº documento', 'numero documento', 'num documento', 'titulo', 'duplicata', 'nota', 'nf'],
  },
  { chave: 'descricao', rotulo: 'Descrição', aliases: ['historico', 'descricao da conta'] },
  { chave: 'loja', rotulo: 'Loja', aliases: ['codigo loja', 'cod loja', 'filial', 'empresa'] },
  {
    chave: 'plano_contas',
    rotulo: 'Plano de contas',
    aliases: ['plano', 'plano de conta', 'conta contabil', 'categoria financeira'],
  },
  {
    chave: 'forma',
    rotulo: 'Forma de pagamento',
    aliases: ['forma', 'forma pagamento', 'forma de recebimento', 'meio de pagamento'],
  },
  { chave: 'parcela', rotulo: 'Parcela', aliases: ['nº parcela', 'numero parcela', 'num parcela', 'parc'] },
  {
    chave: 'data_lancamento',
    rotulo: 'Data de lançamento',
    aliases: ['emissao', 'data emissao', 'dt emissao', 'data lancamento', 'data da compra', 'data'],
  },
  {
    chave: 'vencimento',
    rotulo: 'Vencimento',
    aliases: ['data vencimento', 'dt vencimento', 'vcto', 'venc'],
  },
  {
    chave: 'valor',
    rotulo: 'Valor',
    aliases: ['valor parcela', 'valor original', 'valor da parcela', 'valor titulo'],
  },
  {
    chave: 'valor_pago',
    rotulo: 'Valor já pago',
    aliases: ['valor pago', 'pago', 'valor recebido', 'recebido', 'ja pago', 'valor ja recebido'],
  },
  {
    chave: 'data_pagamento',
    rotulo: 'Data do pagamento',
    aliases: [
      'data pagamento',
      'dt pagamento',
      'data recebimento',
      'ultimo pagamento',
      'data do ultimo pagamento',
    ],
  },
];

export function colunasImportacao(tipo: TipoImportacao): readonly ColunaImportacao[] {
  return tipo === 'produtos'
    ? COLUNAS_IMPORTACAO_PRODUTOS
    : tipo === 'clientes'
      ? COLUNAS_IMPORTACAO_CLIENTES
      : COLUNAS_IMPORTACAO_CONTAS;
}

/** As colunas que a planilha de contas precisa trazer (sem elas a prévia recusa a planilha inteira). */
export const COLUNAS_OBRIGATORIAS_CONTAS = ['tipo', 'cpf_cnpj', 'vencimento', 'valor'] as const;

/**
 * O tipo da conta na planilha (F4-B11): `receber` (`R`, `A receber`, `Receita`, `Crédito`, `Cliente`) ou `pagar`
 * (`P`, `A pagar`, `Despesa`, `Débito`, `Fornecedor`), sem acento e caixa. Vazio = `null`; texto desconhecido = `false`.
 */
export function lerTipoContaPlanilha(valor: unknown): 'pagar' | 'receber' | null | false {
  if (valor === null || valor === undefined) return null;
  const t = normalizarCabecalho(String(valor));
  if (!t) return null;
  if (['r', 'receber', 'areceber', 'contaareceber', 'receita', 'credito', 'cliente'].includes(t))
    return 'receber';
  if (['p', 'pagar', 'apagar', 'contaapagar', 'despesa', 'debito', 'fornecedor'].includes(t)) return 'pagar';
  return false;
}

/**
 * O número da parcela na planilha (F4-B11): `2`, `2/5`, `02 de 05` ou `2-5`. Só informativo (a conta importada tem uma
 * parcela; o número do sistema anterior vai no documento). Vazio = `null`; texto que não é parcela = `false`.
 */
export function lerParcelaPlanilha(valor: unknown): { numero: number; total: number | null } | null | false {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === 'number')
    return Number.isInteger(valor) && valor > 0 ? { numero: valor, total: null } : false;
  const t = String(valor).trim();
  if (!t) return null;
  const m = /^(\d{1,3})(?:\s*(?:\/|-|de)\s*(\d{1,3}))?$/i.exec(t);
  if (!m) return false;
  const numero = Number(m[1]);
  const total = m[2] === undefined ? null : Number(m[2]);
  if (numero < 1 || (total !== null && (total < 1 || numero > total))) return false;
  return { numero, total };
}

/** Cabeçalho comparável: sem acento, minúsculo, só letras e dígitos. */
export function normalizarCabecalho(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export interface MapeamentoColunas {
  /** Chave do layout → índice da coluna na planilha. */
  indices: Record<string, number>;
  /** Cabeçalhos da planilha que não correspondem a nenhuma coluna. */
  ignoradas: string[];
  /** Cabeçalhos repetidos (a primeira ocorrência vale). */
  repetidas: string[];
}

/** Reconhece as colunas pelo cabeçalho (nome do layout, rótulo ou alias). */
export function mapearColunas(cabecalho: readonly string[], tipo: TipoImportacao): MapeamentoColunas {
  const porNome = new Map<string, string>();
  for (const c of colunasImportacao(tipo)) {
    for (const nome of [c.chave, c.rotulo, ...c.aliases]) {
      const n = normalizarCabecalho(nome);
      if (n && !porNome.has(n)) porNome.set(n, c.chave);
    }
  }
  const indices: Record<string, number> = {};
  const ignoradas: string[] = [];
  const repetidas: string[] = [];
  cabecalho.forEach((bruto, i) => {
    const texto = String(bruto ?? '').trim();
    if (!texto) return;
    const chave = porNome.get(normalizarCabecalho(texto));
    const semEquivalente = COLUNAS_SEM_EQUIVALENTE[tipo][normalizarCabecalho(texto)];
    if (!chave) ignoradas.push(semEquivalente ? `${texto} (${semEquivalente})` : texto);
    else if (chave in indices) repetidas.push(texto);
    else indices[chave] = i;
  });
  return { indices, ignoradas, repetidas };
}

/**
 * Número da planilha: célula numérica do xlsx ou texto pt-BR (`1.234,56`, `R$ 9,90`, `12%`) ou com ponto decimal
 * (`1234.56`). Vazio → `null`; texto que não é número → `NaN`.
 */
export function lerNumeroPlanilha(valor: unknown): number | null {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : NaN;
  if (typeof valor === 'boolean') return NaN;
  let t = String(valor)
    .trim()
    .replace(/^R\$\s*/i, '')
    .replace(/%$/, '')
    .replace(/\s/g, '');
  if (!t) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Número da planilha como texto decimal (ADR-05), pronto para o schema: a célula numérica do Excel (binária: um preço
 * calculado vira `3.4899999999999998`, um valor minúsculo `1e-7`) é arredondada às `casas` da coluna; o texto
 * digitado fica como veio (`3,499` → `3.499`, o schema confere as casas). `null` = vazio; `false` = não é número.
 */
export function lerDecimalPlanilha(valor: unknown, casas: number): string | null | false {
  const n = lerNumeroPlanilha(valor);
  if (n === null) return null;
  if (Number.isNaN(n)) return false;
  if (typeof valor === 'number') return dec(n).toDecimalPlaces(casas).toFixed();
  return dec(n).toFixed();
}

/** Booleano da planilha (`Sim`/`Não`, `S`/`N`, `1`/`0`, `Ativo`/`Inativo`, `true`/`false`). */
export function lerBooleanoPlanilha(valor: unknown): boolean | null {
  if (valor === null || valor === undefined || valor === '') return null;
  if (typeof valor === 'boolean') return valor;
  if (typeof valor === 'number') return valor !== 0;
  const t = normalizarCabecalho(String(valor));
  if (['sim', 's', '1', 'true', 'ativo', 'ativa', 'yes', 'y', 'x'].includes(t)) return true;
  if (['nao', 'n', '0', 'false', 'inativo', 'inativa', 'no'].includes(t)) return false;
  return null;
}

/** Código numérico lido como texto: o Excel guarda EAN/NCM como número (sem zeros à esquerda e às vezes `7.89E+12`). */
export function lerCodigoPlanilha(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === 'number') {
    if (!Number.isFinite(valor)) return null;
    return Number.isInteger(valor) ? BigInt(valor).toString() : String(valor);
  }
  const t = String(valor).trim();
  return t || null;
}

/**
 * Categorias de uma célula: a nossa planilha traz o caminho (`CERVEJA > LATA`); o Nuvem3, a lista com cada
 * categoria seguida de vírgula (`CERVEJA,`, `MERCEARIA,PIPOCA,`). Separa pela vírgula **não** seguida de espaço (o
 * Nuvem3 tem nomes com vírgula e espaço: `NICSALTS, JUICE E PODS,` é uma categoria só) e ignora o vazio final. Cada
 * item pode ainda ser um caminho `PAI > FILHA` (separado depois, na análise).
 */
export function lerListaCategorias(texto: string): string[] {
  return texto
    .split(/,(?! )/)
    .map((p) => p.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
}

/**
 * NCM da planilha só com os dígitos; com 7 dígitos é a célula numérica do Excel que perdeu o zero à esquerda (os
 * capítulos 01 a 09: `9030090` = `09030090`, `4022130` = `04022130`) e o zero volta.
 */
export function lerNcmPlanilha(valor: string | null): { ncm: string; completado: boolean } | null {
  const digitos = valor?.replace(/\D/g, '') ?? '';
  if (!digitos) return null;
  return digitos.length === 7
    ? { ncm: `0${digitos}`, completado: true }
    : { ncm: digitos, completado: false };
}

/**
 * Unidade por extenso do Nuvem3 e variações comuns → sigla do seed (`unidades_medida`). A comparação é sem acento,
 * caixa e pontuação (`normalizarCabecalho`).
 */
export const SINONIMOS_UNIDADE_PLANILHA: Readonly<Record<string, string>> = {
  unidade: 'UN',
  unidades: 'UN',
  unid: 'UN',
  und: 'UN',
  unit: 'UN',
  conjunto: 'CJ',
  conjuntos: 'CJ',
  conj: 'CJ',
  pacote: 'PCT',
  pacotes: 'PCT',
  pac: 'PCT',
  pc: 'PC',
  peca: 'PC',
  pecas: 'PC',
  caixa: 'CX',
  caixas: 'CX',
  fardo: 'FD',
  fardos: 'FD',
  litro: 'L',
  litros: 'L',
  lt: 'L',
  quilograma: 'KG',
  quilogramas: 'KG',
  quilo: 'KG',
  quilos: 'KG',
  kilo: 'KG',
  kilograma: 'KG',
  grama: 'G',
  gramas: 'G',
  gr: 'G',
  mililitro: 'ML',
  mililitros: 'ML',
  metro: 'M',
  metros: 'M',
  mt: 'M',
  centimetro: 'CM',
  centimetros: 'CM',
  metroquadrado: 'M2',
  metrocubico: 'M3',
  duzia: 'DZ',
  duzias: 'DZ',
  par: 'PAR',
  pares: 'PAR',
  kit: 'KIT',
};

/**
 * Acha a unidade pelo texto da planilha: sigla (`UN`), descrição cadastrada (`Unidade`, `Conjunto`) ou sinônimo do
 * Nuvem3 (`Pacote` → `PCT`), sem acento/caixa. `null` = não existe na empresa.
 */
export function resolverUnidadePlanilha<T extends { sigla: string; descricao: string }>(
  texto: string,
  unidades: readonly T[],
): T | null {
  return indiceUnidadesPlanilha(unidades)(texto);
}

/**
 * O `resolverUnidadePlanilha` com o índice das unidades montado uma vez: a análise da planilha resolve cada linha
 * sem percorrer a lista de unidades de novo (o custo fica linear nas linhas e nas unidades).
 */
export function indiceUnidadesPlanilha<T extends { sigla: string; descricao: string }>(
  unidades: readonly T[],
): (texto: string) => T | null {
  const porSigla = new Map(unidades.map((u) => [normalizarCabecalho(u.sigla), u]));
  const porDescricao = new Map(unidades.map((u) => [normalizarCabecalho(u.descricao), u]));
  return (texto) => {
    const chave = normalizarCabecalho(texto);
    if (!chave) return null;
    const sinonimo = SINONIMOS_UNIDADE_PLANILHA[chave];
    return (
      porSigla.get(chave) ??
      porDescricao.get(chave) ??
      (sinonimo ? porSigla.get(normalizarCabecalho(sinonimo)) : undefined) ??
      null
    );
  };
}

/**
 * Coluna `Excluir` do Nuvem3: afirmativo (`S`, `Sim`, `X`, `1`, `true`) = `true`; vazio ou negativo (`N`, `Não`, `0`)
 * = `false`; qualquer outro texto = `null` (não reconhecido, avisado na prévia).
 */
export function lerExcluirPlanilha(valor: unknown): boolean | null {
  if (valor === null || valor === undefined) return false;
  if (typeof valor === 'string' && !valor.trim()) return false;
  if (typeof valor === 'string' && /^(in)?ativ[oa]$/i.test(normalizarCabecalho(valor))) return null;
  return lerBooleanoPlanilha(valor);
}

export type TipoBalancaPlanilha = 'nao_usa' | 'peso' | 'unidade';

/**
 * Coluna de balança (`UsaBalancaEtiquetadoraStr` do Nuvem3 ou `Balança` do nosso layout), pelo mapeamento provisório
 * (`MAPEAMENTO_PROVISORIO_NUVEM3.balanca`): `Peso`/`Pesável`/`KG` ou um afirmativo (`Sim`, `S`) = pesado na balança
 * etiquetadora; `Unidade`/`Unitário` = vendido por unidade na balança; negativo = não usa. Vazio = `null`; texto não
 * reconhecido = `false`.
 */
export function lerBalancaPlanilha(valor: unknown): TipoBalancaPlanilha | null | false {
  if (valor === null || valor === undefined || (typeof valor === 'string' && !valor.trim())) return null;
  const m = MAPEAMENTO_PROVISORIO_NUVEM3.balanca;
  const t = normalizarCabecalho(String(valor));
  if ((m.peso as readonly string[]).includes(t)) return 'peso';
  if ((m.unidade as readonly string[]).includes(t)) return 'unidade';
  if ((m.naoUsa as readonly string[]).includes(t)) return 'nao_usa';
  const b = lerBooleanoPlanilha(valor);
  if (b === null) return false;
  return b ? 'peso' : 'nao_usa';
}

/** O texto da balança na exportação (`Peso`, `Unidade`, `Não usa`), que `lerBalancaPlanilha` lê de volta. */
export function formatarBalancaPlanilha(tipo: string | null | undefined): string | null {
  if (!tipo) return null;
  return (MAPEAMENTO_PROVISORIO_NUVEM3.balanca.rotulos as Record<string, string>)[tipo] ?? null;
}

/** Posição do combo vinda da planilha: o componente é achado na gravação pelo código (interno, EAN ou número). */
export interface ItemComposicao {
  codigo: string;
  quantidade: string;
  rotulo: string | null;
}

/**
 * Coluna `composicao` (ERP 8.2.17; decisão 95), pelo mapeamento provisório (`MAPEAMENTO_PROVISORIO_NUVEM3.composicao`):
 * `7891149103102*1 | CERV-001*2 [Gelo de sabor]` — código interno, EAN ou código numérico do componente, `*` ou ` x `
 * e a quantidade (padrão 1), rótulo opcional entre colchetes; separados por `|`, `;` ou quebra de linha. Sem
 * alternativas: a troca de componente é cadastrada no ERP.
 */
export function lerComposicao(texto: string): { itens: ItemComposicao[]; erros: string[] } {
  const itens: ItemComposicao[] = [];
  const erros: string[] = [];
  for (const parte of texto
    .split(MAPEAMENTO_PROVISORIO_NUVEM3.composicao.separadores)
    .map((p) => p.trim())
    .filter(Boolean)) {
    const m =
      /^(.+?)(?:\s*\*\s*|\s+[xX×]\s+)([\d.,]+)\s*(?:\[(.*)\])?$/.exec(parte) ??
      /^(.+?)()\s*(?:\[(.*)\])?$/.exec(parte);
    const codigo = m?.[1]?.trim() ?? '';
    const qtdTexto = m?.[2] ? m[2] : '1';
    const n = lerNumeroPlanilha(qtdTexto);
    if (!codigo || n === null || Number.isNaN(n) || !(n > 0)) {
      erros.push(`Composição: "${parte}" inválida (use código*quantidade)`);
      continue;
    }
    itens.push({ codigo, quantidade: String(n), rotulo: m?.[3]?.trim().slice(0, 60) || null });
  }
  return { itens, erros };
}

/** Valores decimais iguais como decimal (`2,5` = `2.50`), sem `number`; vazio só é igual a vazio. */
export function mesmoDecimal(a: string | null | undefined, b: string | null | undefined): boolean {
  const vazio = (v: string | null | undefined) => v === null || v === undefined || v === '';
  if (vazio(a) || vazio(b)) return vazio(a) && vazio(b);
  return dec(a!).eq(dec(b!));
}

/**
 * Palavras genéricas de embalagem/variante que se repetem entre marcas diferentes (`SKOL LATA` × `BRAHMA LATA`): não
 * contam como palavra em comum na proteção do código.
 */
const PALAVRAS_GENERICAS = new Set([
  'LATA',
  'LATAO',
  'LONG',
  'NECK',
  'GARRAFA',
  'GARRAFINHA',
  'PET',
  'VIDRO',
  'PACK',
  'PACOTE',
  'CAIXA',
  'FARDO',
  'UNIDADE',
  'LITRO',
  'LITROS',
  'COM',
  'SEM',
  'GAS',
  'ZERO',
  'DIET',
  'LIGHT',
  'ORIGINAL',
  'TRADICIONAL',
  'SABOR',
  'SABORES',
  'COLA',
  'PURO',
  'PURA',
  'NATURAL',
  'GELADO',
  'GELADA',
  'RETORNAVEL',
  'DESCARTAVEL',
  'PILSEN',
  'LAGER',
  'PREMIUM',
  'ESPECIAL',
  'EXTRA',
  'MEDIO',
  'MEDIA',
  'GRANDE',
  'PEQUENO',
  'PEQUENA',
  'MINI',
  'NOVO',
  'NOVA',
  'PARA',
  'DOS',
  'DAS',
]);

/**
 * Palavras que identificam o produto, na ordem: ≥ 3 letras, sem acento e sem dígitos (`350ML`, `LT` e `2L` não contam),
 * sem as genéricas de embalagem. O prefixo de categoria do Nuvem3 (`CERVEJA - AMSTEL ULTRA`) sai: quase todo produto
 * da categoria o tem.
 */
function palavrasNome(nome: string): string[] {
  const semPrefixo = /^[^-]{2,30}\s+-\s+(.+)$/.exec(nome)?.[1] ?? nome;
  return [
    ...new Set(
      semPrefixo
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .split(/[^A-Z0-9]+/)
        .filter((p) => p.length >= 3 && !/\d/.test(p) && !PALAVRAS_GENERICAS.has(p)),
    ),
  ];
}

/** Mesma palavra, ou abreviação de ≥ 4 letras (`CERV` × `CERVEJA`, `HEINE` × `HEINEKEN`). */
const mesmaPalavra = (a: string, b: string) =>
  a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/**
 * Proteção do cruzamento pelo código (Id Produto, decisão 102): nomes parecidos = a 1ª palavra significativa (em geral
 * a marca) é a mesma **ou** a maioria das palavras coincide (Jaccard ≥ 0,5). `CERVEJA - AMSTEL ULTRA LN` × `CERV
 * AMSTEL ULTRA 330` → parecidos; `CERVEJA - SKOL LATA 350ML` × `CERVEJA - BRAHMA LATA 350ML`, `COCA COLA 2L` ×
 * `PEPSI COLA 2L` e `AGUA CRYSTAL` × `CARVAO 3KG` → diferentes (as palavras de embalagem não contam).
 * Sem palavras para comparar (nome só com números/siglas curtas/genéricas) conta como parecido.
 */
export function nomesParecidos(a: string, b: string): boolean {
  const x = palavrasNome(a);
  const y = palavrasNome(b);
  if (!x.length || !y.length) return true;
  if (mesmaPalavra(x[0]!, y[0]!)) return true;
  const comuns = x.filter((p) => y.some((q) => mesmaPalavra(p, q))).length;
  return comuns / (x.length + y.length - comuns) >= 0.5;
}

/** Partículas e formas societárias, que não identificam a pessoa. */
const PARTICULAS_NOME_PESSOA = new Set(
  'DA DE DO DAS DOS E LTDA ME MEI EPP EIRELI SA CIA COMERCIO COMERCIAL DISTRIBUIDORA'.split(' '),
);

/**
 * O mesmo nome de pessoa ou empresa, para confirmar o cadastro achado só pelo código (decisão 256): todas as palavras
 * do nome mais curto estão no outro (`MARIA SILVA` × `Maria Teste da Silva`), com a inicial valendo a palavra (`J.
 * SOUZA`). Mais rígido que `nomesParecidos`: o primeiro nome igual não basta (`MARIA SILVA` × `MARIA SOUZA`).
 */
export function nomesDaMesmaPessoa(a: string, b: string): boolean {
  const palavras = (nome: string) => {
    const todas = nome
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .split(/[^A-Z0-9]+/)
      .filter(Boolean);
    const proprias = todas.filter((p) => !PARTICULAS_NOME_PESSOA.has(p));
    return proprias.length ? proprias : todas;
  };
  const [curto, longo] = [palavras(a), palavras(b)].sort((x, y) => x.length - y.length) as [
    string[],
    string[],
  ];
  // Um nome só (`MARIA`) não diz qual das Marias é.
  if (!curto.length || (curto.length === 1 && longo.length > 1)) return false;
  const livres = [...longo];
  return curto.every((p) => {
    const i = livres.findIndex((q) => q === p || ((p.length === 1 || q.length === 1) && p[0] === q[0]));
    if (i >= 0) livres.splice(i, 1);
    return i >= 0;
  });
}

// ---------------------------------------------------------------- Opções, prévia e resultado

const booleanoForm = z.preprocess(
  (v) =>
    v === 'true' || v === 'on' || v === '1' ? true : v === 'false' || v === '0' || v === '' ? false : v,
  z.boolean().default(false),
);

const vazioIndefinido = (v: unknown) => (v === '' || v === null ? undefined : v);

const camposOpcoesImportacao = z.object({
  /**
   * Loja dos preços por loja, do estoque mínimo e, sem `estoqueId`, do estoque (8.6). Obrigatória para produtos,
   * salvo quando o "Atualizar estoque" vai para um estoque escolhido (o CD, sem loja; F2-B11).
   */
  lojaId: z.preprocess(vazioIndefinido, z.uuid('Escolha a loja').optional()),
  atualizarEstoque: booleanoForm,
  atualizarEstoqueMinimo: booleanoForm,
  atualizarPrecos: booleanoForm,
  criarMarcasCategorias: booleanoForm,
  /**
   * Estoque do "Atualizar estoque" (F2-B11): qualquer estoque permitido para movimentar, inclusive o sem loja (o CD).
   * Vazio = o estoque da loja escolhida.
   */
  estoqueId: z.preprocess(vazioIndefinido, z.uuid('Estoque inválido').optional()),
  /**
   * Hora da contagem do "Atualizar estoque" (F2-B11; ERP 13.1.5): obrigatória com ele. O AJUSTE_IMPORTACAO lança
   * nessa hora (`retroativoPermitido`), e as vendas e movimentos posteriores a ela são descontados, como no "Definir".
   */
  dataContagem: z.preprocess(vazioIndefinido, dataContagemSchema.optional()),
});

function regrasOpcoesImportacao(v: z.output<typeof camposOpcoesImportacao>, ctx: z.RefinementCtx) {
  if (v.atualizarEstoque && v.dataContagem === undefined)
    ctx.addIssue({
      code: 'custom',
      path: ['dataContagem'],
      message: 'Informe a data/hora da contagem',
    });
}

export const opcoesImportacaoSchema = camposOpcoesImportacao.superRefine(regrasOpcoesImportacao);
export type OpcoesImportacao = z.output<typeof opcoesImportacaoSchema>;

export const confirmarImportacaoSchema = camposOpcoesImportacao
  .extend({ arquivoId: z.uuid() })
  .superRefine(regrasOpcoesImportacao);

/**
 * Ação prevista da linha: `sem_alteracao` = registro existente igual à planilha (nada é gravado, nem auditoria nem
 * versão nova para o sync); `inativar` = coluna `Excluir` afirmativa em produto existente.
 */
export const ACOES_LINHA_IMPORTACAO = ['criar', 'atualizar', 'sem_alteracao', 'inativar', 'ignorar'] as const;
export type AcaoLinhaImportacao = (typeof ACOES_LINHA_IMPORTACAO)[number];

/** Inconsistências do relatório (roadmap Fase 1 / 15.2): o código facilita filtrar e somar na prévia. */
export const CODIGOS_AVISO_IMPORTACAO = [
  'ean_duplicado',
  'ean_invalido',
  'ncm_invalido',
  'sem_preco',
  'marca_inexistente',
  'categoria_inexistente',
  'cidade_inexistente',
  'documento_invalido',
  'combo_sem_posicoes',
  'codigo_conflito',
  'estoque_negativo',
  'exclusao_sem_produto',
  'possivel_duplicata',
  'conta_quitada',
  'nome_diferente',
  'fora_do_credito',
  'outro',
] as const;
export type CodigoAvisoImportacao = (typeof CODIGOS_AVISO_IMPORTACAO)[number];
export const ROTULOS_AVISO_IMPORTACAO: Record<CodigoAvisoImportacao, string> = {
  ean_duplicado: 'EAN duplicado',
  ean_invalido: 'EAN inválido',
  ncm_invalido: 'NCM inválido',
  sem_preco: 'Sem preço',
  marca_inexistente: 'Marca inexistente',
  categoria_inexistente: 'Categoria inexistente',
  cidade_inexistente: 'Cidade não encontrada',
  documento_invalido: 'CPF/CNPJ inválido',
  combo_sem_posicoes: 'Combo sem posições',
  codigo_conflito: 'Conferir código',
  estoque_negativo: 'Estoque negativo',
  exclusao_sem_produto: 'Excluir sem produto',
  possivel_duplicata: 'Possível duplicata',
  conta_quitada: 'Já quitada',
  nome_diferente: 'Nome diferente do cadastro',
  fora_do_credito: 'Fora do crédito do caixa',
  outro: 'Outro',
};

export interface OcorrenciaImportacao {
  codigo: CodigoAvisoImportacao;
  campo: string | null;
  mensagem: string;
}

/** Diferença de um campo entre o registro atual e a planilha (valores já formatados em pt-BR para exibir). */
export interface AlteracaoImportacao {
  campo: string;
  rotulo: string;
  de: string | null;
  para: string | null;
}

export interface LinhaPreviaImportacao {
  /** Número da linha na planilha (cabeçalho = 1). */
  linha: number;
  acao: AcaoLinhaImportacao;
  /** Nome/descrição para identificar a linha. */
  descricao: string;
  /** Registro existente que será atualizado. */
  registroId: string | null;
  /** Erros impedem a linha (ação `ignorar`). */
  erros: string[];
  /** Inconsistências que não impedem: a linha é gravada e entra no relatório. */
  avisos: OcorrenciaImportacao[];
  /** `atualizar`/`inativar`: o que muda, campo a campo (só esses campos são gravados). */
  alteracoes?: AlteracaoImportacao[];
}

export interface ResumoImportacao {
  linhas: number;
  criar: number;
  atualizar: number;
  sem_alteracao: number;
  inativar: number;
  ignorar: number;
  comAviso: number;
  /** Quantas linhas têm cada inconsistência. */
  porAviso: Partial<Record<CodigoAvisoImportacao, number>>;
}

/**
 * Os totais das contas que a importação grava (F4-B11), para conferir com o sistema anterior antes e depois: por tipo,
 * quantas contas, o valor, o já pago e o que fica em aberto (texto decimal), e quantas pessoas têm conta.
 */
export interface TotaisImportacaoContas {
  receber: { contas: number; valor: string; pago: string; aberto: string };
  pagar: { contas: number; valor: string; pago: string; aberto: string };
  pessoas: number;
}

export interface PreviaImportacao {
  tipo: TipoImportacao;
  /** Arquivo guardado para a confirmação (a tarefa relê a planilha). */
  arquivoId: string;
  nomeArquivo: string;
  colunasReconhecidas: string[];
  colunasIgnoradas: string[];
  resumo: ResumoImportacao;
  /** Até `LIMITE_LINHAS_PREVIA` linhas: as com erro/aviso primeiro. */
  linhas: LinhaPreviaImportacao[];
  /** Contas (F4-B11): os totais das linhas que serão gravadas. */
  totaisContas?: TotaisImportacaoContas;
}

export interface ResultadoImportacao {
  tipo: TipoImportacao;
  criados: number;
  atualizados: number;
  /** Linhas iguais ao cadastro (nada gravado). */
  semAlteracao: number;
  /** Produtos inativados pela coluna `Excluir`. */
  inativados: number;
  comErro: number;
  comAviso: number;
  porAviso: Partial<Record<CodigoAvisoImportacao, number>>;
  /** Acerto "Definir" gerado pela coluna `estoque_atual` (8.6); com mais de 5.000 produtos, o primeiro de `acertos`. */
  acertoId: string | null;
  acertoCodigo: number | null;
  /**
   * Todos os acertos "Definir" gerados (F2-B11): acima de `LIMITE_ITENS_ACERTO` produtos a contagem vira vários, com
   * a mesma hora da contagem, como na importação de contagem (F2-B9). Ausente nos resultados de antes do F2-B11.
   */
  acertos?: Array<{ id: string; codigo: number }>;
  /** Contas (F4-B11): os totais das contas gravadas e quantas pessoas têm conta gravada (receber e pagar). */
  totaisContas?: TotaisImportacaoContas;
}

export function resumirLinhas(linhas: readonly LinhaPreviaImportacao[]): ResumoImportacao {
  const r: ResumoImportacao = {
    linhas: linhas.length,
    criar: 0,
    atualizar: 0,
    sem_alteracao: 0,
    inativar: 0,
    ignorar: 0,
    comAviso: 0,
    porAviso: {},
  };
  for (const l of linhas) {
    r[l.acao]++;
    if (l.avisos.length) r.comAviso++;
    for (const codigo of new Set(l.avisos.map((a) => a.codigo)))
      r.porAviso[codigo] = (r.porAviso[codigo] ?? 0) + 1;
  }
  return r;
}

// ---------------------------------------------------------------- Exportação de ida e volta (F2-B40)

/** Chaves dos provedores na exportação comum (F2-B29): `GET /produtos/exportacao` e `GET /pessoas/exportacao`. */
export const EXPORTACAO_CATALOGO_PRODUTOS = 'catalogo-produtos';
export const EXPORTACAO_CATALOGO_CLIENTES = 'catalogo-clientes';

/** Acima disto a exportação do catálogo vira a tarefa do F2-B29 (ERP 8.5: "Gera tarefa acima de 5.000 linhas"). */
export const LIMITE_EXPORTACAO_CATALOGO = 5_000;

/**
 * O cabeçalho que a exportação escreve para uma coluna do layout: o rótulo de `COLUNAS_IMPORTACAO_*` (que
 * `mapearColunas` reconhece), para a planilha exportada voltar inteira na importação.
 */
export function rotuloColunaImportacao(tipo: TipoImportacao, chave: string): string {
  const c = colunasImportacao(tipo).find((x) => x.chave === chave);
  if (!c) throw new Error(`Coluna de importação desconhecida: ${tipo}.${chave}`);
  return c.rotulo;
}

/** Booleano da query (`true`/`1`/`on` e `false`/`0`); vazio = o padrão. */
const booleanoQuery = (padrao: boolean) =>
  z.preprocess(
    (v) =>
      v === 'true' || v === 'on' || v === '1' || v === true
        ? true
        : v === 'false' || v === '0' || v === false
          ? false
          : v === '' || v === null || v === undefined
            ? undefined
            : v,
    z.boolean('Use true ou false').default(padrao),
  );

/**
 * Filtros da exportação de produtos (ERP 8.5). A loja (`lojaId`) dá o preço da loja, o estoque mínimo e o estoque atual
 * (o do estoque da loja); o estoque sem loja (`estoqueId`, o CD) dá só o estoque atual; sem nenhum dos dois ("Todas"),
 * a planilha sai sem as colunas da loja. `informacoesNf` acrescenta as colunas fiscais gravadas; `estoqueZerado`
 * (saldo ≤ 0 no estoque) exige a loja ou o estoque. A entrada crua vai para a tarefa e é validada de novo lá.
 */
export const filtrosExportacaoProdutosSchema = z
  .object({
    lojaId: z.preprocess(vazioIndefinido, z.uuid('Loja inválida').optional()),
    estoqueId: z.preprocess(vazioIndefinido, z.uuid('Estoque inválido').optional()),
    informacoesNf: booleanoQuery(false),
    ncmInvalido: booleanoQuery(false),
    estoqueZerado: booleanoQuery(false),
    somenteAtivos: booleanoQuery(true),
  })
  .superRefine((v, ctx) => {
    if (v.lojaId && v.estoqueId)
      ctx.addIssue({
        code: 'custom',
        path: ['estoqueId'],
        message: 'Escolha a loja ou o estoque, não os dois',
      });
    if (v.estoqueZerado && !v.lojaId && !v.estoqueId)
      ctx.addIssue({
        code: 'custom',
        path: ['estoqueZerado'],
        message: 'Escolha a loja ou o estoque para o filtro de estoque zerado ou negativo',
      });
  });
export type FiltrosExportacaoProdutos = z.output<typeof filtrosExportacaoProdutosSchema>;

/** Filtros da exportação de clientes (ERP 8.5): as pessoas da categoria Cliente, não anonimizadas. */
export const filtrosExportacaoClientesSchema = z.object({ somenteAtivos: booleanoQuery(true) });
export type FiltrosExportacaoClientes = z.output<typeof filtrosExportacaoClientesSchema>;
