/**
 * Handler do `venda.finalizada` (SYNC 9.7, 10.2; bloco C6b da 1C): grava a venda inteira que veio do caixa (cabeçalho,
 * itens, complementos, pagamentos, parcelas, TEF e PIX), lança o estoque com o motor do documento (C6a,
 * `lancarDocumento`) **antes** do `INSERT` da venda, para o custo de cada item já entrar nele, e atualiza
 * `numeracoes`, os alertas e a relevância `compra` do cliente. O financeiro (contas a receber, consolidação,
 * crédito) é da Fase 4. O vale (F3-B42; SYNC 10.2, 14.4): só na venda que nasceu na v3, o pagamento `tipo_forma = vale`
 * baixa o vale (`utilizacao`, pelo `uq_movimentos_vale_pagamento`) e consome a reserva do mesmo pagamento, com o vale
 * travado antes de qualquer outra escrita; o vale que a nuvem não tem abre o `VALE_DESCONHECIDO` e é lançado quando
 * chegar (D212; `handlers/vales.ts`). A v3 recusa o pagamento em vale sem o `vale_id`, o `vale_id` em outra forma e o
 * `transferido_de_id` que não é de uma venda cancelada do caixa (`conferirPagamentosV3`). A v1 e a v2 com pagamento em
 * vale gravam o pagamento sem baixar vale nenhum.
 *
 * Regras do estoque (SYNC 10.2, com as decisões da 1C, README da API › decisão 133):
 * - estoque = `contexto.estoque_id` do envelope se ainda for válido e da loja do terminal (o atual ou um que ela já
 *   teve, decisão 212); senão `lojas.estoque_id` atual, com o alerta `ESTOQUE_CONTEXTO_INVALIDO` quando o contexto
 *   trazia um estoque que não vale. Tipo = o `padrao` (Disponível);
 * - baixa o item não cancelado cujo produto, **pelo valor atual da nuvem**, controla estoque e não é `kit`,
 *   `produzido` nem `servico` (o combo chega desmembrado em componentes, que são itens; o produzido não tem saldo
 *   próprio, D17). O item com `componentes_estoque` (ficha técnica, aceitando o legado `origem = 'kit'`) baixa a lista
 *   como `BAIXA_INSUMO` no lugar dele; o mesmo insumo do mesmo item vira um movimento só com a soma (T4);
 * - complemento (F3-B14; MD 3.6.8; só no evento que nasceu na v2): com `produtos_complementos.baixa_estoque` e o produto
 *   vinculado, **pelo cadastro atual da nuvem**, baixa o vinculado como `VENDA_PDV` (quantidade do item × quantidade do
 *   complemento × `quantidade_baixa`), ou, com a `componentes_estoque` da linha (vinculado Produzido), os insumos como
 *   `BAIXA_INSUMO`; `documento_item_id` = id da linha do complemento (T4). O livre, o sem `baixa_estoque`, o
 *   desconhecido e o do item cancelado não baixam; o vinculado sem saldo próprio entra só no custo, pelo de referência;
 * - o casco cobrado (`vasilhame_item_origem_id`) sai como `VASILHAME_VENDIDO` no lugar do `VENDA_PDV`; os cascos
 *   trazidos (`vasilhames[].devolvidos`) entram como `VASILHAME_DEVOLVIDO` no tipo `vasilhame_vazio`, com o
 *   `documento_item_id` derivado da venda (T4); `emprestados` > 0 (comodato, só no evento que nasceu na v3, F3-B39):
 *   `VASILHAME_EMPRESTADO` (−) no tipo **padrão**, como o casco cobrado, e não no `vasilhame_vazio` (D200), com o mesmo
 *   item derivado, fora do `custo_total`; e o empréstimo em `movimentos_comodato` para a pessoa (alias resolvido),
 *   também do casco que não controla estoque (`estoques/comodato.ts`). Na v1 e na v2 o empréstimo recusa o evento,
 *   também no Reprocessar (`versaoOrigem`);
 * - quantidade na unidade base (o PDV já multiplica o fardo), com `unidade_documento`/`fator` do código lido;
 *   `data_movimento = finalizada_em`; saldo negativo nunca recusa (15.1, O15 do dono): vira um `ESTOQUE_NEGATIVO`
 *   deduplicado por estoque, produto e variação;
 * - movimento anterior à contagem de um "Definir" já efetivado ganha um `ACERTO_COMPENSACAO` de sinal oposto contra o
 *   último "Definir" da linha (15.3; ERP 13.1.5 regra 3; T23 no índice de idempotência), pela `compensarDefinir` do
 *   motor (`estoques/compensacao.ts`, F2-B4), a mesma do cancelamento, dos cascos e dos documentos do ERP.
 *
 * Custo (SYNC 10.2): `itens_venda.custo_unitario = Σ custo_total dos movimentos do item ÷ quantidade`, e
 * `vendas.custo_total` = Σ dos itens não cancelados. Item sem baixa (não controla estoque, serviço, produzido sem a
 * ficha no payload) fica com o custo de referência do cadastro (`preco_custo`; T22); no item com ficha, o insumo que
 * não baixa entra pelo custo de referência dele (`preco_custo × quantidade`, T22); item cancelado, sem custo. O custo
 * dos complementos que baixam (ou que só entram pelo de referência) soma ao do item antes da divisão (F3-B14).
 *
 * Conferências que não recusam (SYNC 9.7 "Fechamento das contas" e "Itens de combo", P6; 16.2): as somas da venda
 * (pagamentos aprovados × total, troco, subtotal, valor líquido de cada item e o grupo do combo) e o produto já
 * excluído ou inativo antes da venda viram os alertas `VENDA_INCONSISTENTE` e `PRODUTO_INATIVO_VENDIDO`; a venda
 * grava como veio. Os ids que a nuvem não conhece (F3-B14; padrões da Fase 3): o `lote_id` (tem FK) é gravado nulo, com
 * o texto do lote mantido e o alerta `LOTE_DESCONHECIDO`; o `promocao_id` (sem FK) fica cru, porque o
 * `ck_itens_venda_promocao` exige o id quando há desconto da promoção, e abre `PROMOCAO_DESCONHECIDA`.
 *
 * Vendedor e comissão (F3-B28; PDV 15; SYNC 10.2; MD 3.11.3): o `vendedor_id` da venda e o de cada item só ficam gravados
 * quando o usuário existe, não está excluído e é vendedor (`usuarios.vendedor`) **hoje**; senão o id vira nulo (a coluna
 * tem FK) e abre o `VENDA_VENDEDOR_INVALIDO`, sem recusar (P6; corrida offline: o caixa vendeu antes de receber a
 * exclusão). Vale para toda versão (o PDV até o 0.13 manda sempre nulo) e para a forma B do `venda.cancelada`. A
 * comissão prevista (`comissaoPrevista` do shared: o % do produto ?? o do vendedor, arred2 do líquido) entra no
 * `INSERT` sempre que há vendedor válido, **em qualquer versão**: o caixa novo que volta a gravar a v1 (a API deixou de
 * anunciar a v2 entre abrir e finalizar a venda) manda o vendedor e não pode ficar sem comissão para sempre (o item é
 * imutável); a v1 do caixa instalado, também no Reprocessar, tem o vendedor sempre nulo e segue sem comissão, como
 * antes. O vendedor do item é o dele ou, sem ele, o da venda; o item cancelado e a venda de baixa interna ficam sem
 * comissão. Nunca reescrita.
 *
 * Baixa interna (F3-B51; PDV 16.14; MD 7.3; D102, D232, D233; README da API › decisão 276): uma detecção só, em toda
 * venda e em qualquer versão (`classificarBaixaInterna`, `vendas/baixa-interna.ts`): há pagamento aprovado e **todos**
 * têm `tipo_forma = 'consumo_interno'` no evento e no cadastro da forma. Ela serve à comissão (sem comissão), ao estoque
 * e ao alerta. No estoque, só no evento que nasceu na v3 (`versaoOrigem >= 3`, também no Reprocessar): as saídas do
 * item, do componente do combo, do casco cobrado, do insumo da ficha técnica e do complemento (próprio ou por ficha)
 * saem como `BAIXA_INTERNA` no lugar de `VENDA_PDV`, `VASILHAME_VENDIDO` e `BAIXA_INSUMO`; os vazios trazidos e os cascos
 * emprestados (que o caixa não aceita com a forma; se chegarem, aplica) ficam com o tipo próprio. A v1 e a v2 continuam
 * com os movimentos de sempre. A mistura com forma comum, ou o `tipo_forma` do evento diferente do cadastro, entra como
 * venda comum (nunca recusa) com o alerta crítico `BAIXA_INTERNA_MISTURADA` (um por venda). O `tipo_forma` lido no
 * `preparar` é relido depois do `INSERT` dos pagamentos (`conferirTiposFormaInalterados`): mudou no meio (a edição da
 * forma gravou antes da 7300001 da venda), a transação do evento é refeita.
 *
 * Lote (F3-B20; PDV 10.8, 10.10; MD 3.6.9; D76, D126): o item com o `lote_id` baixa desse lote, se ele é do produto,
 * da variação e do estoque do movimento (ou sem estoque); senão (outro estoque, outro produto) o `lote_id` vira nulo no
 * item, como o desconhecido do F3-B14 (o texto e a validade do lote ficam: o que o caixa mostrou e imprimiu), e a baixa
 * cai no FEFO (`loteDoItem`). O item sem o id e com o texto (o lote digitado fora da lista) baixa do lote que o texto
 * escolhe entre os vivos do produto com `estoque_id` nulo ou igual ao do movimento (`lotesPeloTexto`); não achou, FEFO.
 * O cancelamento estorna cada movimento no lote dele.
 *
 * Idempotência (SYNC 8.4): a venda que já existe com o mesmo id e o mesmo conteúdo (cabeçalho e todas as linhas) é
 * `ja_existia` sem efeito; com outro conteúdo, `AGREGADO_DIVERGENTE`. Outro id com o mesmo número no caixa é
 * `NUMERO_VENDA_DUPLICADO` (13.1; o 23505 de `uq_vendas_numero` é a segunda barreira, `traduzirErroBanco`).
 */
import {
  ALERTA_BAIXA_INTERNA_MISTURADA,
  CODIGO_NUMERO_VENDA_IMPLAUSIVEL,
  CODIGO_RENUMERACAO_SEM_NUMERO,
  comissaoPrevista,
  dec,
  decTexto,
  escolherLotePeloTexto,
  NUMERO_VENDA_MAXIMO,
  payloadVendaFinalizadaSchema,
  payloadVendaFinalizadaV2Schema,
  payloadVendaFinalizadaV3Schema,
  type Dec,
  type PayloadVendaCanceladaEmAndamento,
  type PayloadVendaFinalizada,
  type PayloadVendaFinalizadaV2,
  type PayloadVendaFinalizadaV3,
} from '@genesis/shared';
import { eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { agruparEm } from '../../comum/colecoes.js';
import { lancarComodato } from '../../estoques/comodato.js';
import { compensarDefinir } from '../../estoques/compensacao.js';
import {
  itemDerivadoDocumento,
  lancarDocumento,
  LINHAS_POR_COMANDO,
  lerCadastrosEstoque,
  type CadastroProdutoEstoque,
  type CadastrosEstoque,
  type MovimentoDoDocumento,
  type NovoMovimento,
} from '../../estoques/movimentos.js';
import {
  cobrancasPix,
  itensVenda,
  itensVendaComplementos,
  pagamentosVenda,
  parcelasVenda,
  transacoesTef,
  vendas,
} from '../../database/empresa/schema/index.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import { tocarPessoas } from '../toque.js';
import { ErroRegraEvento } from '../erros.js';
import { dentroDaMargem, margemNumeracaoCaixa, ultimoNumeroConhecido } from '../numeracao.js';
import { ALERTA_CADASTRO_PRODUTO, abrirAlertaCadastro } from './alertas.js';
import {
  agregadoDivergente,
  colunasDivergentes,
  conferirEscopoLinha,
  gravarAlerta,
  registrarAuditoriaPdv,
  type CatalogoHandlers,
  type ContextoHandler,
  type DependenciaEvento,
} from './comum.js';
import { acertarTrocasDaVenda, type AcertoTrocas } from './trocas-acerto.js';
import {
  classificarBaixaInterna,
  conferirTiposFormaInalterados,
  lerTiposForma,
  type BaixaInternaDetectada,
} from '../../vendas/baixa-interna.js';
import {
  conferirPagamentosV3,
  lancarValesDaVenda,
  pagamentosComVale,
  travarValesDaVenda,
  vincularTrocasImediatas,
  type ValesDaVenda,
} from './vales.js';

/** SYNC 10.2: o estoque do contexto do envelope não vale (ou não é da loja); a venda baixou do estoque atual da loja. */
export const ALERTA_ESTOQUE_CONTEXTO_INVALIDO = 'ESTOQUE_CONTEXTO_INVALIDO';
/** SYNC 15.1: linha de saldo negativa depois da venda (um alerta aberto por estoque, produto e variação). */
export const ALERTA_ESTOQUE_NEGATIVO = 'ESTOQUE_NEGATIVO';
/** SYNC 9.7: as somas da venda não fecham (P6: a venda grava como veio). Um alerta por venda. */
export const ALERTA_VENDA_INCONSISTENTE = 'VENDA_INCONSISTENTE';
/** SYNC 16.2 (conflito 28): produto excluído ou inativado no ERP antes da venda offline. Um por loja e produto. */
export const ALERTA_PRODUTO_INATIVO_VENDIDO = 'PRODUTO_INATIVO_VENDIDO';
/**
 * F3-B14 (padrões da Fase 3): o item traz um `lote_id` que não existe em `produtos_lotes`. A coluna tem FK: o item é
 * gravado sem o id (o texto do lote fica) e a baixa cai na regra sem lote (FEFO). Um aberto por lote.
 */
export const ALERTA_LOTE_DESCONHECIDO = 'LOTE_DESCONHECIDO';
/**
 * F3-B14 (padrões da Fase 3): o item traz um `promocao_id` que não existe em `promocoes`. Sem FK, o id fica gravado
 * como veio (anular quebraria o `ck_itens_venda_promocao` do item com desconto da promoção). Um aberto por promoção.
 */
export const ALERTA_PROMOCAO_DESCONHECIDA = 'PROMOCAO_DESCONHECIDA';
/**
 * F3-B28 (padrões da Fase 3): a venda ou o item traz um `vendedor_id` que não existe, foi excluído ou não é vendedor. A
 * coluna tem FK: o id é gravado nulo (sem comissão) e a venda é aceita. Um aberto por vendedor.
 */
export const ALERTA_VENDA_VENDEDOR_INVALIDO = 'VENDA_VENDEDOR_INVALIDO';

/** Tipos de produto sem saldo próprio: o combo baixa os componentes (itens), o produzido a ficha, o serviço nada. */
const TIPOS_SEM_BAIXA_PROPRIA: readonly string[] = ['kit', 'produzido', 'servico'];

/**
 * T15 (desvio da MD 3.5.4): a linha `compra` que já existe só tem `ultima_ocorrencia_em` atualizada quando a venda é
 * pelo menos este intervalo mais nova. Cada UPDATE dá versão nova e desce a todos os PDVs da loja: o cliente que compra
 * várias vezes no dia geraria esse ruído a cada venda, e a expiração (meses) não precisa de precisão maior.
 */
export const INTERVALO_RELEVANCIA_COMPRA = '1 day';

type ItemVenda = PayloadVendaFinalizada['itens_venda'][number];
type ComplementoVenda = PayloadVendaFinalizadaV2['itens_venda_complementos'][number];
type Linha = Record<string, unknown>;

/**
 * O documento inteiro da venda que o caixa manda: o `venda.finalizada` e a forma B do `venda.cancelada` (a venda em
 * andamento cancelada, SYNC 9.9 B), gravados pelas mesmas funções (`conferirDocumentoVenda`, `montarLinhas`,
 * `gravarLinhasVenda`); só o `venda.finalizada` mexe no estoque.
 */
export type DocumentoVendaCaixa = PayloadVendaFinalizada | PayloadVendaCanceladaEmAndamento;

const minusculo = (v: string) => v.toLowerCase();
const reais = (v: string) => `R$ ${v.replace('.', ',')}`;

/**
 * As pessoas citadas pela venda (cliente, pagamento, cascos), como vieram: a mesma lista resolve os aliases no
 * `preparar` e vira as dependências `pessoa` (SYNC 8.5). Fonte nova de `pessoa_id` entra aqui, senão a pessoa criada no
 * caixa e ainda pendente deixa de reter a venda e a FK falha.
 */
export function pessoasDaVenda(p: DocumentoVendaCaixa): string[] {
  return [
    p.vendas.cliente_id,
    ...p.pagamentos_venda.map((pg) => pg.pessoa_id),
    ...p.vasilhames.map((x) => x.pessoa_id),
  ].filter((id): id is string => !!id);
}

// ---------------------------------------------------------------- conferências da venda (SYNC 9.7, P6)

/** Uma soma da venda que não fecha: `calculado` sai das linhas, `informado` é o que o caixa gravou. */
export interface DiferencaVenda {
  regra: 'pagamentos' | 'troco' | 'subtotal_bruto' | 'valor_liquido' | 'kit';
  calculado: string;
  informado: string;
  item_venda_id?: string;
  kit_grupo_id?: string;
}

/**
 * As conferências do "Fechamento das contas" e do combo (SYNC 9.7), em centavos exatos (`dec`, ADR-05): Σ
 * `pagamentos_venda.valor` aprovados = `vendas.total`; `vendas.troco` = Σ troco dos aprovados; `subtotal_bruto` = Σ
 * `valor_bruto` dos itens não cancelados; `valor_liquido` de cada item não cancelado = `valor_bruto − desconto_item −
 * desconto_promocao − desconto_rateado + acrescimo_rateado + frete_rateado` (MD 3.11.3); e, por `kit_grupo_id`, Σ
 * `valor_bruto` dos itens não cancelados do grupo = `arred2(kit_quantidade × kit_preco_unitario)`. Coluna ausente vale
 * o padrão do banco (zero; pagamento sem `status` = `aprovado`).
 */
export function conferirSomasVenda(p: PayloadVendaFinalizada): DiferencaVenda[] {
  const v = p.vendas;
  const d2 = (x: Dec) => decTexto(x, 2);
  const soma = (xs: ReadonlyArray<string | null | undefined>) => xs.reduce((s, x) => s.plus(dec(x)), dec(0));
  const diferencas: DiferencaVenda[] = [];
  const conferir = (
    regra: DiferencaVenda['regra'],
    calculado: Dec,
    informado: string | null | undefined,
    extra = {},
  ) => {
    if (!calculado.eq(dec(informado))) {
      diferencas.push({ regra, calculado: d2(calculado), informado: d2(dec(informado)), ...extra });
    }
  };
  const aprovados = p.pagamentos_venda.filter((pg) => (pg.status ?? 'aprovado') === 'aprovado');
  conferir('pagamentos', soma(aprovados.map((pg) => pg.valor)), v.total);
  conferir('troco', soma(aprovados.map((pg) => pg.troco)), v.troco);
  const vivos = p.itens_venda.filter((i) => !i.cancelado);
  conferir('subtotal_bruto', soma(vivos.map((i) => i.valor_bruto)), v.subtotal_bruto);
  const grupos = new Map<string, ItemVenda[]>();
  for (const i of vivos) {
    const liquido = dec(i.valor_bruto)
      .minus(dec(i.desconto_item))
      .minus(dec(i.desconto_promocao))
      .minus(dec(i.desconto_rateado))
      .plus(dec(i.acrescimo_rateado))
      .plus(dec(i.frete_rateado));
    conferir('valor_liquido', liquido, i.valor_liquido, { item_venda_id: minusculo(i.id) });
    if (i.kit_grupo_id) {
      const g = grupos.get(minusculo(i.kit_grupo_id));
      if (g) g.push(i);
      else grupos.set(minusculo(i.kit_grupo_id), [i]);
    }
  }
  for (const [grupo, itens] of grupos) {
    const { kit_quantidade: q, kit_preco_unitario: preco } = itens[0]!;
    conferir('kit', dec(decTexto(dec(q).times(dec(preco)), 2)), d2(soma(itens.map((i) => i.valor_bruto))), {
      kit_grupo_id: grupo,
    });
  }
  return diferencas;
}

// ---------------------------------------------------------------- payload → colunas

interface ColunaMapeada {
  chave: string;
  instante: boolean;
  uuid: boolean;
}

const mapas = new WeakMap<PgTable, Map<string, ColunaMapeada>>();

/** Coluna do banco (`snake_case`) → chave do Drizzle, com o tipo que pede conversão. */
function mapaColunas(tabela: PgTable): Map<string, ColunaMapeada> {
  let m = mapas.get(tabela);
  if (!m) {
    m = new Map(
      Object.entries(getTableColumns(tabela)).map(([chave, c]) => [
        c.name,
        { chave, instante: c.columnType === 'PgTimestamp', uuid: c.columnType === 'PgUUID' },
      ]),
    );
    mapas.set(tabela, m);
  }
  return m;
}

/**
 * A linha do payload (chaves = colunas, T17) como o Drizzle grava: só as colunas da tabela (o que é só do payload,
 * como `componentes_estoque`, fica de fora), instantes em `Date` e uuids em minúsculas (o `z.uuid()` aceita as duas
 * caixas e o banco devolve minúsculas: sem isso o reenvio da mesma venda parecia divergente). Chave ausente fica de fora
 * e a coluna recebe o padrão do banco.
 */
export function paraColunas(tabela: PgTable, obj: object): Linha {
  const mapa = mapaColunas(tabela);
  const linha: Linha = {};
  for (const [k, v] of Object.entries(obj)) {
    const col = mapa.get(k);
    if (!col || v === undefined) continue;
    linha[col.chave] =
      col.instante && typeof v === 'string'
        ? new Date(v)
        : col.uuid && typeof v === 'string'
          ? minusculo(v)
          : v;
  }
  return linha;
}

// ---------------------------------------------------------------- preparar (antes da trava 7300001)

/** O que a conferência do documento resolve antes da trava: as pessoas pelos aliases e o cliente definitivo. */
export interface DocumentoConferido {
  /** `pessoa_id` recebido (minúsculas) → o definitivo (`pessoas_aliases`, MD 3.5.2). */
  pessoas: Map<string, string>;
  clienteId: string | null;
  /**
   * Os `complemento_id` do documento que existem em `produtos_complementos` (minúsculas), com o vínculo e a baixa
   * **atuais** da nuvem (F3-B14). O que a nuvem não conhece é gravado nulo (FK da 0028, F2-B45): a venda nunca é
   * recusada por isso, e o grupo e a descrição ficam no item.
   */
  complementos: Map<string, ComplementoNuvem>;
  /**
   * Os `lote_id` dos itens que existem em `produtos_lotes` (minúsculas), com o produto, a variação e o estoque do lote.
   * O que a nuvem não conhece é gravado nulo (a coluna tem FK; F3-B14), com o texto do lote mantido: sem isso o 23503 do
   * `INSERT` recusava a venda inteira. O de outro produto, variação ou estoque também (F3-B20; `loteDoItem`).
   */
  lotes: Map<string, LoteNuvem>;
  /**
   * Os `vendedor_id` citados (cabeçalho e itens) que valem hoje: o usuário existe, não está excluído e é vendedor
   * (F3-B28), com o % de comissão dele. O resto é gravado nulo (a coluna tem FK), com o alerta.
   */
  vendedores: Map<string, VendedorNuvem>;
}

/** O vendedor como a nuvem o tem hoje (F3-B28): o % de comissão do cadastro (`usuarios.comissao_pct`). */
export interface VendedorNuvem {
  comissaoPct: string;
}

/** O lote como a nuvem o tem (MD 3.6.9; F3-B20): o produto, a variação e o estoque (nulo = sem estoque), em minúsculas. */
export interface LoteNuvem {
  produtoId: string;
  variacaoId: string | null;
  estoqueId: string | null;
}

/** O complemento como a nuvem o tem hoje (MD 3.6.8): o produto vinculado (nulo no livre) e a baixa. */
export interface ComplementoNuvem {
  produtoId: string | null;
  baixaEstoque: boolean;
  quantidadeBaixa: string;
}

/** Os ids dos itens que a nuvem não conhece e que não recusam o documento (F3-B14): os alertas. */
export interface IdsDesconhecidos {
  /** `promocao_id` que a nuvem não conhece → os itens que o trazem (minúsculas). */
  promocoesDesconhecidas: Map<string, string[]>;
  /** `lote_id` que a nuvem não conhece → os itens que o trazem (minúsculas). */
  lotesDesconhecidos: Map<string, string[]>;
  /** `vendedor_id` que não vale (F3-B28) → os registros que o trazem (o id da venda e os dos itens, minúsculas). */
  vendedoresInvalidos: Map<string, string[]>;
}

interface VendaPreparada extends DocumentoConferido, IdsDesconhecidos {
  cadastros: CadastrosEstoque;
  /** Estoque da baixa (SYNC 10.2) e o do contexto que não vale (alerta), em minúsculas. */
  estoqueId: string;
  estoqueContextoInvalido: string | null;
  /** O cliente existe e não está excluído (relevância `compra` só para quem desce). */
  clienteVivo: boolean;
  /** Itens de produto com variações vendidos sem a variação (F2-B34), por produto: o alerta de cadastro. */
  semVariacao: Map<string, ProdutoSemVariacao>;
  /**
   * O lote digitado no caixa sem o id (D76; F3-B20): item (minúsculas) → o lote que o texto escolhe na nuvem
   * (`lotesPeloTexto`). O item sem lote igual fica fora (a baixa cai no FEFO).
   */
  lotesPeloTexto: Map<string, string>;
  /**
   * F3-B28 (com algum vendedor válido, em qualquer versão): o `comissao_pct` de cada produto dos itens
   * (minúsculas; nulo = sem o % próprio, vale o do vendedor) e se a venda é de baixa interna (sem comissão).
   */
  comissao: { produtos: Map<string, string | null>; consumoInterno: boolean } | null;
  /**
   * F3-B51: a detecção da baixa interna (em toda venda) e o `tipo_forma` do cadastro de cada forma dos pagamentos,
   * como o `preparar` o leu (relido depois do `INSERT` dos pagamentos, `conferirTiposFormaInalterados`).
   */
  baixaInterna: BaixaInternaDetectada & { tiposForma: Map<string, string> };
}

/** O produto com variações que o caixa vendeu sem a variação (F2-B34; SYNC 15.1): o primeiro item que o mostrou. */
interface ProdutoSemVariacao {
  nome: string;
  itemId: string;
  /** A variação do código lido (`produtos_codigos_barras.variacao_id`), quando o código era o de uma variação. */
  variacaoDoCodigo: string | null;
  codigoLido: string | null;
}

/** `dados.tipo_alerta` do `CADASTRO_PRODUTO` aberto pela nuvem quando a venda traz o pai sem a variação (F2-B34). */
export const TIPO_ALERTA_VENDA_SEM_VARIACAO = 'venda_sem_variacao';

/**
 * F2-B34 (SYNC 15.1; D44): o item não cancelado sem `variacao_id` cujo código lido é o de uma variação, ou cujo produto é
 * "Com variações" com variação ativa na nuvem. A venda nunca é recusada por isso (o PDV 0.10.0 das lojas não tem a
 * guarda, e o da R1 com `pdv.recusa_produto_com_variacoes` desligada vende o pai): a baixa fica no pai, e o ERP é avisado.
 * Só lendo, no `preparar`, com os cadastros atuais (como o resto da venda).
 */
async function produtosSemVariacao(
  tx: DbEmpresa,
  p: PayloadVendaFinalizada,
  cadastros: CadastrosEstoque,
): Promise<Map<string, ProdutoSemVariacao>> {
  const itens = p.itens_venda.filter((i) => !i.cancelado && !i.variacao_id);
  const comVariacoes = itens
    .map((i) => minusculo(i.produto_id))
    .filter((id) => cadastros.produtos.get(id)?.tipo === 'com_variacoes');
  const codigos = itens.flatMap((i) => (i.codigo_barras_id ? [minusculo(i.codigo_barras_id)] : []));
  if (!comVariacoes.length && !codigos.length) return new Map();
  const { rows: ativos } = comVariacoes.length
    ? await tx.execute<{ produto_id: string }>(sql`
        select distinct produto_id from produtos_variacoes
         where produto_id = any(${`{${[...new Set(comVariacoes)].join(',')}}`}::uuid[]) and ativo and excluido_em is null`)
    : { rows: [] };
  const { rows: deVariacao } = codigos.length
    ? await tx.execute<{ id: string; variacao_id: string }>(sql`
        select id, variacao_id from produtos_codigos_barras
         where id = any(${`{${[...new Set(codigos)].join(',')}}`}::uuid[]) and variacao_id is not null`)
    : { rows: [] };
  const comAtiva = new Set(ativos.map((r) => r.produto_id));
  const variacaoDoCodigo = new Map(deVariacao.map((r) => [r.id, r.variacao_id]));
  const resultado = new Map<string, ProdutoSemVariacao>();
  for (const item of itens) {
    const produtoId = minusculo(item.produto_id);
    const variacao = item.codigo_barras_id
      ? (variacaoDoCodigo.get(minusculo(item.codigo_barras_id)) ?? null)
      : null;
    if (resultado.has(produtoId) || (!variacao && !comAtiva.has(produtoId))) continue;
    resultado.set(produtoId, {
      nome: cadastros.produtos.get(produtoId)!.nome,
      itemId: minusculo(item.id),
      variacaoDoCodigo: variacao,
      codigoLido: item.codigo_lido ?? null,
    });
  }
  return resultado;
}

/** O id definitivo de uma pessoa citada pelo payload (`pessoas_aliases` já lidos em `resolverAliases`). */
export const resolverPessoa = (prep: Pick<DocumentoConferido, 'pessoas'>, id: string | null | undefined) =>
  id ? (prep.pessoas.get(minusculo(id)) ?? minusculo(id)) : null;

/** `pessoa_id` recebido (minúsculas) → o definitivo, para os que são alias de outra pessoa (MD 3.5.2). */
export async function resolverAliases(
  tx: DbEmpresa,
  recebidas: readonly string[],
): Promise<Map<string, string>> {
  const pessoas = new Map<string, string>();
  if (!recebidas.length) return pessoas;
  const { rows } = await tx.execute<{ alias_id: string; pessoa_id: string }>(sql`
    select alias_id, pessoa_id from pessoas_aliases
     where alias_id = any(${`{${[...new Set(recebidas.map(minusculo))].join(',')}}`}::uuid[])
       and excluido_em is null`);
  for (const r of rows) pessoas.set(r.alias_id, r.pessoa_id);
  return pessoas;
}

/**
 * A sessão citada por um documento do caixa existe na nuvem e é deste terminal (só lê). Nunca recebida →
 * `SESSAO_INEXISTENTE`; de outro terminal → `ESCOPO_INVALIDO`. A sessão fechada (à força, inclusive) é aceita: o evento
 * tardio do turno entra nela (MD 3.12.1).
 */
export async function conferirSessaoDoDocumento(
  { tx, terminal }: Pick<ContextoHandler, 'tx' | 'terminal'>,
  sessaoId: string,
  documento: string,
): Promise<void> {
  const { rows: sessoes } = await tx.execute<{ terminal_id: string; excluido: boolean }>(sql`
    select terminal_id, excluido_em is not null as excluido from sessoes_caixa where id = ${sessaoId}`);
  const sessao = sessoes[0];
  if (!sessao || sessao.excluido) {
    throw new ErroRegraEvento(
      'SESSAO_INEXISTENTE',
      `Sessão de caixa ${documento} nunca recebida pela nuvem.`,
      {
        sessao_caixa_id: sessaoId,
      },
    );
  }
  if (sessao.terminal_id !== terminal.terminalId) {
    throw new ErroRegraEvento('ESCOPO_INVALIDO', `Sessão de caixa ${documento} de outro terminal.`);
  }
}

/**
 * Conferências do documento da venda que só leem, comuns ao `venda.finalizada` e à forma B do `venda.cancelada`:
 * escopo do cabeçalho e das linhas de TEF/PIX, a sessão, o número (SYNC 13.1) e os aliases das pessoas.
 */
export async function conferirDocumentoVenda(
  ctx: ContextoHandler,
  p: DocumentoVendaCaixa,
): Promise<DocumentoConferido> {
  const { tx, terminal } = ctx;
  const v = p.vendas;
  conferirEscopoLinha({ ...v, terminal_id: v.terminal_id ?? undefined }, terminal, 'vendas');
  for (const [tabela, linhas] of [
    ['transacoes_tef', p.transacoes_tef],
    ['cobrancas_pix', p.cobrancas_pix],
  ] as const) {
    for (const l of linhas) {
      conferirEscopoLinha({ loja_id: l.loja_id, terminal_id: l.terminal_id }, terminal, tabela);
      if (l.venda_id && minusculo(l.venda_id) !== minusculo(v.id)) {
        throw new ErroRegraEvento('PAYLOAD_INVALIDO', `Linha de ${tabela} de outra venda.`, { tabela });
      }
    }
  }
  if (!v.sessao_caixa_id) {
    throw new ErroRegraEvento('PAYLOAD_INVALIDO', 'Venda do caixa sem a sessão de caixa.');
  }
  await conferirSessaoDoDocumento(ctx, v.sessao_caixa_id, 'da venda');
  // SYNC 13.1: o mesmo número com outro id no caixa (o 23505 do INSERT seria a segunda barreira). "Aplicar com novo
  // número" (11.4) troca o número no `aplicar` (`renumerarVenda`): a colisão é justamente o que ele resolve.
  const { rows: mesmoNumero } = ctx.novoNumero
    ? { rows: [] }
    : await tx.execute<{ id: string }>(sql`
    select id from vendas
     where loja_id = ${v.loja_id} and numero_caixa = ${v.numero_caixa} and numero = ${v.numero}
       and id <> ${v.id}
     limit 1`);
  if (mesmoNumero[0]) {
    throw new ErroRegraEvento(
      'NUMERO_VENDA_DUPLICADO',
      `Número ${v.numero_exibicao} já usado por outra venda.`,
      {
        numero: v.numero,
        venda_existente_id: mesmoNumero[0].id,
      },
    );
  }
  // Decisão 212: o número só move a numeração do caixa dentro da margem acima do último conhecido. Acima dela, a venda
  // espera a decisão na fila ("Aplicar com novo número" grava na faixa da renumeração sem avançar a numeração).
  if (!ctx.novoNumero) {
    const conhecido = await ultimoNumeroConhecido(tx, terminal.caixaId, 'venda');
    if (!dentroDaMargem(v.numero, conhecido)) {
      throw new ErroRegraEvento(
        CODIGO_NUMERO_VENDA_IMPLAUSIVEL,
        `Número ${v.numero_exibicao} muito acima da numeração do caixa (último conhecido: ${conhecido}).`,
        { numero: v.numero, ultimo_numero_conhecido: conhecido, margem: margemNumeracaoCaixa() },
      );
    }
  }
  const pessoas = await resolverAliases(tx, pessoasDaVenda(p));
  return {
    pessoas,
    clienteId: resolverPessoa({ pessoas }, v.cliente_id),
    complementos: await complementosConhecidos(tx, p),
    lotes: await lotesConhecidos(
      tx,
      p.itens_venda.flatMap((i) => (i.lote_id ? [i.lote_id] : [])),
    ),
    vendedores: await vendedoresValidos(tx, vendedoresCitados(p)),
  };
}

/** Os `vendedor_id` do cabeçalho e dos itens (F3-B28), na ordem em que aparecem (com repetição). */
const vendedoresCitados = (p: DocumentoVendaCaixa): string[] =>
  [p.vendas.vendedor_id, ...p.itens_venda.map((i) => i.vendedor_id)].flatMap((id) => (id ? [id] : []));

/**
 * Os vendedores citados que valem hoje (F3-B28; padrões da Fase 3): existe, não está excluído e é vendedor. O inativo
 * continua valendo (a venda offline é um fato consumado; quem não pode vender é barrado no caixa). Só lê.
 */
async function vendedoresValidos(
  tx: DbEmpresa,
  citados: readonly string[],
): Promise<Map<string, VendedorNuvem>> {
  const ids = [...new Set(citados.map(minusculo))];
  if (!ids.length) return new Map();
  const { rows } = await tx.execute<{ id: string; comissao_pct: string }>(sql`
    select id::text, comissao_pct::text from usuarios
     where id = any(${`{${ids.join(',')}}`}::uuid[]) and excluido_em is null and vendedor`);
  return new Map(rows.map((r) => [r.id, { comissaoPct: r.comissao_pct }]));
}

/** O `vendedor_id` que a linha grava (minúsculas), ou nulo quando ele não vale (F3-B28; a FK recusaria a venda). */
export function vendedorDaLinha(
  prep: Pick<DocumentoConferido, 'vendedores'>,
  id: string | null | undefined,
): string | null {
  if (!id) return null;
  const v = minusculo(id);
  return prep.vendedores.has(v) ? v : null;
}

/** Os `lote_id` citados que existem em `produtos_lotes` (em qualquer estoque), com o dono de cada um. Só lê. */
export async function lotesConhecidos(
  tx: DbEmpresa,
  citados: readonly string[],
): Promise<Map<string, LoteNuvem>> {
  const ids = [...new Set(citados.map(minusculo))];
  if (!ids.length) return new Map();
  const { rows } = await tx.execute<{
    id: string;
    produto_id: string;
    variacao_id: string | null;
    estoque_id: string | null;
  }>(sql`
    select id::text, produto_id::text, variacao_id::text, estoque_id::text
      from produtos_lotes where id = any(${`{${ids.join(',')}}`}::uuid[])`);
  return new Map(
    rows.map((r) => [r.id, { produtoId: r.produto_id, variacaoId: r.variacao_id, estoqueId: r.estoque_id }]),
  );
}

/**
 * Os `complemento_id` citados pelo documento que existem na nuvem (a exclusão física é bloqueada, 0028), com o vínculo
 * e a baixa de hoje (a baixa da venda segue o cadastro atual, como o `controla_estoque` do item; F3-B14).
 */
async function complementosConhecidos(
  tx: DbEmpresa,
  p: DocumentoVendaCaixa,
): Promise<Map<string, ComplementoNuvem>> {
  const ids = [
    ...new Set(
      p.itens_venda_complementos.flatMap((c) => (c.complemento_id ? [minusculo(c.complemento_id)] : [])),
    ),
  ];
  if (!ids.length) return new Map();
  const { rows } = await tx.execute<{
    id: string;
    produto_id: string | null;
    baixa_estoque: boolean;
    quantidade_baixa: string;
  }>(sql`
    select id::text, produto_id::text, baixa_estoque, quantidade_baixa::text from produtos_complementos
     where id in (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})`);
  return new Map(
    rows.map((r) => [
      r.id,
      { produtoId: r.produto_id, baixaEstoque: r.baixa_estoque, quantidadeBaixa: r.quantidade_baixa },
    ]),
  );
}

/** Os ids citados (em qualquer caixa) que existem na tabela, em minúsculas. Só lê. */
async function idsConhecidos(
  tx: DbEmpresa,
  tabela: 'promocoes',
  citados: readonly string[],
): Promise<Set<string>> {
  const ids = [...new Set(citados.map(minusculo))];
  if (!ids.length) return new Set();
  const { rows } = await tx.execute<{ id: string }>(sql`
    select id::text from ${sql.identifier(tabela)} where id = any(${`{${ids.join(',')}}`}::uuid[])`);
  return new Set(rows.map((r) => r.id));
}

/** Os ids citados pelos itens que a nuvem não conhece → os itens que os trazem (para o alerta). */
function desconhecidosPorItem(
  itens: readonly ItemVenda[],
  id: (i: ItemVenda) => string | null | undefined,
  conhecidos: Pick<ReadonlySet<string>, 'has'>,
): Map<string, string[]> {
  const saida = new Map<string, string[]>();
  for (const i of itens) {
    const v = id(i);
    if (!v || conhecidos.has(minusculo(v))) continue;
    agruparEm(saida, minusculo(v), minusculo(i.id));
  }
  return saida;
}

/**
 * Os `promocao_id` e `lote_id` dos itens que a nuvem não conhece (F3-B14), para os alertas: o `venda.finalizada` e a
 * forma B do `venda.cancelada` usam a mesma conferência (o lote já veio do `conferirDocumentoVenda`). Só lê.
 */
export async function idsDesconhecidos(
  tx: DbEmpresa,
  p: DocumentoVendaCaixa,
  conferido: Pick<DocumentoConferido, 'lotes' | 'vendedores'>,
): Promise<IdsDesconhecidos> {
  const promocoes = await idsConhecidos(
    tx,
    'promocoes',
    p.itens_venda.flatMap((i) => (i.promocao_id ? [i.promocao_id] : [])),
  );
  return {
    promocoesDesconhecidas: desconhecidosPorItem(p.itens_venda, (i) => i.promocao_id, promocoes),
    lotesDesconhecidos: desconhecidosPorItem(p.itens_venda, (i) => i.lote_id, conferido.lotes),
    vendedoresInvalidos: vendedoresInvalidos(p, conferido.vendedores),
  };
}

/** Os `vendedor_id` que não valem (F3-B28) → o id da venda (quando é o do cabeçalho) e os dos itens que o trazem. */
function vendedoresInvalidos(
  p: DocumentoVendaCaixa,
  validos: Pick<ReadonlyMap<string, VendedorNuvem>, 'has'>,
): Map<string, string[]> {
  const saida = new Map<string, string[]>();
  for (const [id, registro] of [
    [p.vendas.vendedor_id, p.vendas.id] as const,
    ...p.itens_venda.map((i) => [i.vendedor_id, i.id] as const),
  ]) {
    if (!id || validos.has(minusculo(id))) continue;
    agruparEm(saida, minusculo(id), minusculo(registro));
  }
  return saida;
}

/**
 * Abre um alerta por `promocao_id` e um por `lote_id` que a nuvem não conhece (F3-B14; padrões da Fase 3: o id é
 * anulado ou fica como veio, com o alerta) e um por `vendedor_id` que não vale (F3-B28: anulado), deduplicado pelo id.
 * Na venda cancelada em andamento (forma B do `venda.cancelada`) não houve baixa nem desconto cobrado, e o texto diz
 * isso. Devolve os tipos dos alertas novos.
 */
export async function alertarIdsDesconhecidos(
  ctx: Pick<ContextoHandler, 'tx' | 'terminal'>,
  v: Pick<DocumentoVendaCaixa['vendas'], 'id' | 'numero_exibicao'>,
  desconhecidos: IdsDesconhecidos,
  situacao: 'finalizada' | 'em_andamento',
): Promise<string[]> {
  const { tx, terminal } = ctx;
  const caixa = String(terminal.numeroCaixa).padStart(2, '0');
  const emAndamento = situacao === 'em_andamento';
  const gerados: string[] = [];
  for (const [tipo, mapa, chave] of [
    [ALERTA_PROMOCAO_DESCONHECIDA, desconhecidos.promocoesDesconhecidas, 'promocao'],
    [ALERTA_LOTE_DESCONHECIDO, desconhecidos.lotesDesconhecidos, 'lote'],
    [ALERTA_VENDA_VENDEDOR_INVALIDO, desconhecidos.vendedoresInvalidos, 'vendedor'],
  ] as const) {
    let novos = 0;
    for (const [id, itens] of mapa) {
      if (chave === 'vendedor') {
        // F3-B28: o vendedor excluído, que nunca existiu ou que deixou de ser vendedor (corrida offline, P6).
        const novo = await gravarAlerta(tx, {
          tipo,
          severidade: 'aviso',
          titulo: emAndamento
            ? `Venda ${v.numero_exibicao} cancelada em andamento com um vendedor que não vale`
            : `Venda ${v.numero_exibicao} com um vendedor que não vale`,
          mensagem:
            (emAndamento
              ? `O caixa ${caixa} cancelou em andamento uma venda com um vendedor que não existe no ERP, foi ` +
                'excluído ou não é mais vendedor. A venda cancelada foi registrada sem o vendedor. '
              : `O caixa ${caixa} vendeu com um vendedor que não existe no ERP, foi excluído ou não é mais ` +
                'vendedor. A venda foi aceita sem o vendedor e sem comissão. ') +
            'Confira o cadastro do usuário ("É vendedor") e a sincronização do terminal.',
          lojaId: terminal.lojaId,
          entidade: 'vendas',
          registroId: v.id,
          dados: { vendedor_id: id, venda_id: minusculo(v.id), registros: itens },
          chaveDeduplicacao: `${tipo.toLowerCase()}:${id}`,
        });
        if (novo) novos++;
        continue;
      }
      const qual = chave === 'promocao' ? 'uma promoção' : 'um lote';
      const novo = await gravarAlerta(tx, {
        tipo,
        severidade: 'aviso',
        titulo: emAndamento
          ? `Venda ${v.numero_exibicao} cancelada em andamento com ${qual} que a nuvem não conhece`
          : `Venda ${v.numero_exibicao} com ${qual} que a nuvem não conhece`,
        mensagem:
          (emAndamento
            ? `O caixa ${caixa} cancelou em andamento uma venda com ${qual} que não existe no ERP. A venda cancelada ` +
              'foi registrada (sem estoque nem financeiro) '
            : `O caixa ${caixa} vendeu com ${qual} que não existe no ERP. A venda foi aceita `) +
          (chave === 'promocao'
            ? 'com o desconto e o id da promoção como vieram. '
            : emAndamento
              ? 'sem o vínculo do lote (o texto do lote ficou no item). '
              : 'sem o vínculo do lote (o texto do lote ficou no item), e a baixa saiu sem o lote. ') +
          'Confira o cadastro e a sincronização do terminal.',
        lojaId: terminal.lojaId,
        entidade: 'vendas',
        registroId: v.id,
        dados: { [`${chave}_id`]: id, venda_id: minusculo(v.id), itens_venda: itens },
        chaveDeduplicacao: `${tipo.toLowerCase()}:${id}`,
      });
      if (novo) novos++;
    }
    if (novos) gerados.push(tipo);
  }
  return gerados;
}

/**
 * Os cascos citados por um documento do caixa (bloco `vasilhames` da venda, devolução avulsa) são produtos do tipo
 * `vasilhame` (MD 3.12.6): outro produto que controla estoque entraria no `vasilhame_vazio` sem erro e só apareceria num
 * inventário. Tipo errado → `PAYLOAD_INVALIDO` (o produto existe; a conferência de existência vem antes).
 */
export function conferirCascos(
  ids: readonly string[],
  cadastros: Pick<CadastrosEstoque, 'produtos'>,
  documento: string,
): void {
  const naoCascos = [...new Set(ids.map(minusculo))].filter(
    (id) => cadastros.produtos.get(id)?.tipo !== 'vasilhame',
  );
  if (naoCascos.length) {
    throw new ErroRegraEvento('PAYLOAD_INVALIDO', `Casco ${documento} que não é produto do tipo vasilhame.`, {
      produtos: naoCascos,
    });
  }
}

/**
 * O estoque do documento do caixa (SYNC 10.2): o do contexto, se ainda válido e da loja do terminal, senão o atual da
 * loja.
 */
export interface EstoqueEscolhido {
  estoqueId: string;
  /** O do contexto que não vale (alerta `ESTOQUE_CONTEXTO_INVALIDO`), ou nulo. */
  estoqueContextoInvalido: string | null;
}

/** `contexto.estoque_id` do envelope em minúsculas: o estoque que `lerCadastrosEstoque` precisa conferir. */
export const estoqueDoContexto = (ctx: Pick<ContextoHandler, 'evento'>) =>
  ctx.evento.contexto.estoque_id ? minusculo(ctx.evento.contexto.estoque_id) : null;

/**
 * Escolhe o estoque com os cadastros já lidos (pedindo `estoqueDoContexto` em `estoqueIds`). O do contexto vale quando
 * está ativo e vivo e é da loja do terminal (README da API › decisão 212): o `lojas.estoque_id` atual ou um que a
 * loja já teve. A troca do estoque da loja só acontece pelo cadastro da loja no ERP, que grava o vínculo de antes e o
 * de depois na auditoria (`criar`/`editar` de `lojas`, só de inserção e guardada por 5 anos); vale só a linha do
 * servidor (sem `evento_id`; a do lote de auditoria de um terminal sempre traz o dele, como na decisão 211), e só
 * enquanto ele não for hoje o estoque de outra loja viva. Fora disso — o estoque de outra loja (mesmo um que esta já
 * teve), um depósito, um que a loja nunca usou —, o movimento vai para o estoque atual da loja com o alerta.
 */
export async function escolherEstoque(
  ctx: Pick<ContextoHandler, 'tx' | 'terminal' | 'evento'>,
  cadastros: Pick<CadastrosEstoque, 'estoquesValidos'>,
): Promise<EstoqueEscolhido> {
  const contexto = estoqueDoContexto(ctx);
  const { rows } = await ctx.tx.execute<{ estoque_id: string; da_loja: boolean }>(sql`
    select l.estoque_id::text,
           ${contexto}::uuid is not null and (
             l.estoque_id = ${contexto}::uuid
             or exists (
               select 1 from auditoria a
                where a.entidade = 'lojas' and a.registro_id = l.id and a.acao in ('criar', 'editar')
                  and a.evento_id is null
                  and ${contexto}::text in (a.antes ->> 'estoqueId', a.depois ->> 'estoqueId'))
             -- O que a loja já teve e hoje é o estoque de outra loja viva é daquela loja (o cadastro libera o
             -- estoque trocado para outra loja): não vale, e o movimento vai para o estoque atual com o alerta.
             and not exists (
               select 1 from lojas o
                where o.estoque_id = ${contexto}::uuid and o.id <> l.id and o.excluido_em is null)
           ) as da_loja
      from lojas l
     where l.id = ${ctx.terminal.lojaId}`);
  const loja = rows[0]!;
  const valido = contexto !== null && loja.da_loja && cadastros.estoquesValidos.has(contexto);
  return {
    estoqueId: valido ? contexto : loja.estoque_id,
    estoqueContextoInvalido: contexto !== null && !valido ? contexto : null,
  };
}

/** Conferências que só leem: escopo das linhas, sessão, número, referências e cadastros (C6a, T21). */
async function prepararVenda(ctx: ContextoHandler, p: PayloadVendaFinalizadaV2): Promise<VendaPreparada> {
  const { tx } = ctx;
  const comodato = p.vasilhames.filter((x) => x.emprestados > 0);
  if (comodato.length && ctx.versaoOrigem < 3) {
    // F3-B39: o comodato é da v3 (a onda da R4). A v1 e a v2 com cascos emprestados continuam recusadas pela versão em
    // que o evento nasceu, para um evento parado em `erro` não virar comodato no Reprocessar.
    throw new ErroRegraEvento(
      'PAYLOAD_INVALIDO',
      'Cascos emprestados (comodato) só são aceitos no venda.finalizada v3.',
      { produtos_vasilhame: comodato.map((x) => x.produto_vasilhame_id), versao_origem: ctx.versaoOrigem },
    );
  }
  // F3-B42: o pagamento que baixa o vale (a forma vale com o `vale_id`) e o `transferido_de_id` conferidos; a v1 e a v2,
  // que não baixam vale, continuam como estão.
  if (ctx.versaoOrigem >= 3) await conferirPagamentosV3(ctx, p.vendas.id, p.pagamentos_venda);
  if (ctx.versaoOrigem >= 2) {
    // F3-B14: o movimento do complemento leva o id da linha dele como `documento_item_id` (T4). Com o id de um item da
    // venda, os dois somariam no mesmo movimento e o custo do complemento entraria duas vezes no item.
    const itens = new Set(p.itens_venda.map((i) => minusculo(i.id)));
    const repetidos = p.itens_venda_complementos.filter((c) => itens.has(minusculo(c.id)));
    if (repetidos.length) {
      throw new ErroRegraEvento('PAYLOAD_INVALIDO', 'Complemento com o mesmo id de um item da venda.', {
        itens_venda_complementos: repetidos.map((c) => minusculo(c.id)),
      });
    }
  }
  const conferido = await conferirDocumentoVenda(ctx, p);
  let clienteVivo = false;
  if (conferido.clienteId) {
    const { rows } = await tx.execute<{ vivo: boolean }>(sql`
      select excluido_em is null as vivo from pessoas where id = ${conferido.clienteId}`);
    clienteVivo = rows[0]?.vivo ?? false;
  }

  const estoqueContexto = estoqueDoContexto(ctx);
  const produtoIds = [
    ...p.itens_venda.flatMap((i) => [i.produto_id, ...i.componentes_estoque.map((c) => c.produto_id)]),
    ...p.vasilhames.map((x) => x.produto_vasilhame_id),
    // F3-B14: o vinculado do complemento (da nuvem, sempre existe: FK) e os insumos da ficha dele (do payload, v2).
    ...p.itens_venda_complementos.flatMap((c) => {
      const vinculado = c.complemento_id
        ? conferido.complementos.get(minusculo(c.complemento_id))?.produtoId
        : null;
      return [...(vinculado ? [vinculado] : []), ...c.componentes_estoque.map((x) => x.produto_id)];
    }),
  ].map(minusculo);
  const cadastros = await lerCadastrosEstoque(tx, {
    produtoIds,
    codigoBarrasIds: p.itens_venda.flatMap((i) =>
      i.codigo_barras_id ? [minusculo(i.codigo_barras_id)] : [],
    ),
    estoqueIds: estoqueContexto ? [estoqueContexto] : [],
  });
  // SYNC 11.2: produto que nunca existiu na empresa (o excluído existe e é aceito, 16.2: alerta no `aplicar`).
  const faltam = [...new Set(produtoIds)].filter((id) => !cadastros.produtos.has(id));
  if (faltam.length) {
    throw new ErroRegraEvento('REFERENCIA_INEXISTENTE', 'Produto da venda inexistente na empresa.', {
      produtos: faltam,
    });
  }
  // MD 3.12.6: o bloco `vasilhames` só fala de cascos (`tipo = 'vasilhame'`); outro produto entraria no vasilhame_vazio.
  conferirCascos(
    p.vasilhames.map((x) => x.produto_vasilhame_id),
    cadastros,
    'da venda',
  );
  const estoque = await escolherEstoque(ctx, cadastros);
  // F3-B51: a detecção da baixa interna roda em toda venda (antes, só com vendedor, dentro do `dadosComissao`).
  const tiposForma = await lerTiposForma(
    tx,
    p.pagamentos_venda.map((pg) => pg.forma_pagamento_id),
  );
  const baixaInterna = { ...classificarBaixaInterna(p.pagamentos_venda, tiposForma), tiposForma };
  return {
    ...conferido,
    cadastros,
    ...estoque,
    clienteVivo,
    semVariacao: await produtosSemVariacao(tx, p, cadastros),
    ...(await idsDesconhecidos(tx, p, conferido)),
    lotesPeloTexto: await lotesPeloTexto(tx, p, estoque.estoqueId),
    // F3-B28: em qualquer versão (a v1 do caixa novo também traz o vendedor; a do instalado, nunca).
    comissao: conferido.vendedores.size
      ? await dadosComissao(tx, p, baixaInterna.situacao === 'baixa_interna')
      : null,
    baixaInterna,
  };
}

/**
 * O que a comissão prevista lê (F3-B28): o `comissao_pct` dos produtos dos itens. A venda de baixa interna (a detecção
 * única do F3-B51, `classificarBaixaInterna`) fica sem comissão (MD 3.10.1; D142: nulos, não 0); a misturada é venda
 * comum (padrões da Fase 3). Só lê.
 */
async function dadosComissao(
  tx: DbEmpresa,
  p: PayloadVendaFinalizadaV2,
  consumoInterno: boolean,
): Promise<NonNullable<VendaPreparada['comissao']>> {
  const produtos = [...new Set(p.itens_venda.map((i) => minusculo(i.produto_id)))];
  const { rows } = await tx.execute<{ id: string; comissao_pct: string | null }>(sql`
    select id::text, comissao_pct::text from produtos where id = any(${`{${produtos.join(',')}}`}::uuid[])`);
  return { produtos: new Map(rows.map((r) => [r.id, r.comissao_pct])), consumoInterno };
}

/**
 * A comissão prevista de cada item (F3-B28; `comissaoPrevista`), na ordem dos itens, com o vendedor já conferido na
 * linha (o do item ou, sem ele, o da venda). Sem `prep.comissao` (nenhum vendedor válido), tudo nulo.
 */
export function comissoesDosItens(
  itens: readonly ItemVenda[],
  linhas: Pick<LinhasVenda, 'venda' | 'itens'>,
  prep: Pick<VendaPreparada, 'vendedores' | 'comissao'>,
): Array<{ comissaoPct: string | null; valorComissao: string | null }> {
  return itens.map((item, n) => {
    const vendedor = (linhas.itens[n]?.vendedorId ?? linhas.venda.vendedorId ?? null) as string | null;
    if (!prep.comissao || !vendedor) return { comissaoPct: null, valorComissao: null };
    return comissaoPrevista({
      valorLiquido: item.valor_liquido,
      pctProduto: prep.comissao.produtos.get(minusculo(item.produto_id)) ?? null,
      pctVendedor: prep.vendedores.get(vendedor)?.comissaoPct ?? null,
      cancelado: item.cancelado,
      consumoInterno: prep.comissao.consumoInterno,
    });
  });
}

/**
 * O lote que o caixa digitou fora da lista (D76 = F3-Q5 (A); PDV 10.8 e 10.10, regra 15; MD 3.6.9; F3-B20): o item
 * não cancelado sem `lote_id` e com o texto do lote é procurado pelo código **só entre os lotes vivos do produto (e da
 * variação) com `estoque_id` nulo ou igual ao estoque do movimento**, pela mesma escolha do caixa
 * (`escolherLotePeloTexto` do shared: sem os espaços das pontas e sem diferença de maiúsculas, o de texto exato
 * primeiro, depois o do estoque e a ordem do caixa). Achou, a baixa sai desse lote (o motor confere de novo produto,
 * variação e estoque); não achou, a baixa cai no FEFO. O item grava como veio (`lote_id` nulo, o texto mantido): o
 * lote achado depende do cadastro de hoje (o texto de um lote pode mudar), e a conferência do reenvio (SYNC 8.4) não
 * pode divergir por isso. O lote inativo continua achável (ele existe na loja); o `lote_id` informado que a nuvem
 * conhece, mas que é de outro produto ou de outro estoque, não passa por aqui: vira nulo no item e no movimento
 * (`loteDoItem`) e a baixa cai no FEFO. Só lê.
 */
async function lotesPeloTexto(
  tx: DbEmpresa,
  p: DocumentoVendaCaixa,
  estoqueId: string,
): Promise<Map<string, string>> {
  const itens = p.itens_venda.filter((i) => !i.cancelado && !i.lote_id && i.lote?.trim());
  const saida = new Map<string, string>();
  if (!itens.length) return saida;
  const produtos = [...new Set(itens.map((i) => minusculo(i.produto_id)))];
  const { rows } = await tx.execute<{
    id: string;
    produto_id: string;
    variacao_id: string | null;
    estoque_id: string | null;
    lote: string;
    validade: string | null;
  }>(sql`
    select id::text, produto_id::text, variacao_id::text, estoque_id::text, lote, validade::text
      from produtos_lotes
     where produto_id = any(${`{${produtos.join(',')}}`}::uuid[]) and excluido_em is null
       and (estoque_id is null or estoque_id = ${estoqueId}::uuid)`);
  for (const i of itens) {
    const variacao = i.variacao_id ? minusculo(i.variacao_id) : null;
    const candidatos = rows
      .filter((r) => r.produto_id === minusculo(i.produto_id) && r.variacao_id === variacao)
      .map((r) => ({ id: r.id, lote: r.lote, validade: r.validade, estoqueId: r.estoque_id }));
    const escolhido = escolherLotePeloTexto(i.lote!, candidatos, estoqueId);
    if (escolhido) saida.set(minusculo(i.id), escolhido.id);
  }
  return saida;
}

// ---------------------------------------------------------------- linhas da venda

export interface LinhasVenda {
  venda: Linha;
  itens: Linha[];
  /**
   * O `lote_id` que o caixa mandou em cada item (minúsculas; nulo sem id), fora do `INSERT`: a conferência do reenvio
   * (SYNC 8.4) aceita no item gravado esse id ou nulo (F3-B14 e F3-B20: a nuvem anulou o desconhecido ou o de outro
   * estoque, e a resposta pode mudar com o cadastro ou o estoque da loja de hoje).
   */
  lotesDoCaixa: Map<string, string | null>;
  /**
   * O `vendedor_id` que o caixa mandou no cabeçalho e em cada item (pelo id da venda ou do item, minúsculas; nulo sem
   * ele), fora do `INSERT`: no reenvio, o gravado é esse ou nulo (F3-B28: o vendedor que deixou de valer é anulado, e
   * a resposta pode mudar com o cadastro de hoje).
   */
  vendedoresDoCaixa: Map<string, string | null>;
  complementos: Linha[];
  pagamentos: Linha[];
  parcelas: Linha[];
  tef: Linha[];
  pix: Linha[];
}

/**
 * As linhas como a nuvem grava (sem o custo, que sai do estoque): o `INSERT` e a conferência do reenvio usam esta.
 * `estoqueId` é o do movimento (`loteDoItem`); nulo na venda em andamento cancelada (forma B), que não movimenta.
 */
export function montarLinhas(
  ctx: ContextoHandler,
  p: DocumentoVendaCaixa,
  prep: Pick<DocumentoConferido, 'clienteId' | 'pessoas' | 'complementos' | 'lotes' | 'vendedores'>,
  estoqueId: string | null,
): LinhasVenda {
  const vendaId = minusculo(p.vendas.id);
  return {
    venda: {
      ...paraColunas(vendas, p.vendas),
      // A venda do caixa é sempre do terminal dono (o cabeçalho anulável é da venda do ERP).
      terminalId: ctx.terminal.terminalId,
      clienteId: prep.clienteId,
      // F3-B28: o vendedor que não vale hoje (FK) vira nulo, com o alerta.
      vendedorId: vendedorDaLinha(prep, p.vendas.vendedor_id),
      // T5: hora não confirmada no ERP quando o PDV finalizou sem relógio confiável (SYNC 12.4).
      relogioConfiavel: ctx.evento.relogio_confiavel ?? true,
    },
    itens: p.itens_venda.map((i) => ({
      ...paraColunas(itensVenda, i),
      // F3-B14: `lote_id` tem FK; o que a nuvem não conhece vira nulo (o texto do lote fica); F3-B20: o de outro produto,
      // variação ou estoque também. O `promocao_id`, sem FK, fica como veio (`ck_itens_venda_promocao`).
      ...(i.lote_id ? { loteId: loteDoItem(prep, i, estoqueId) } : {}),
      vendedorId: vendedorDaLinha(prep, i.vendedor_id),
    })),
    lotesDoCaixa: new Map(
      p.itens_venda.map((i) => [minusculo(i.id), i.lote_id ? minusculo(i.lote_id) : null]),
    ),
    vendedoresDoCaixa: new Map(
      [
        [p.vendas.id, p.vendas.vendedor_id] as const,
        ...p.itens_venda.map((i) => [i.id, i.vendedor_id] as const),
      ].map(([id, vendedor]) => [minusculo(id), vendedor ? minusculo(vendedor) : null]),
    ),
    complementos: p.itens_venda_complementos.map((c) => ({
      ...paraColunas(itensVendaComplementos, c),
      complementoId:
        c.complemento_id && prep.complementos.has(minusculo(c.complemento_id))
          ? minusculo(c.complemento_id)
          : null,
    })),
    pagamentos: p.pagamentos_venda.map((pg) => ({
      ...paraColunas(pagamentosVenda, pg),
      pessoaId: resolverPessoa(prep, pg.pessoa_id),
    })),
    parcelas: p.parcelas_venda.map((pa) => paraColunas(parcelasVenda, pa)),
    // TEF e PIX do caixa pertencem a esta venda: sem `venda_id` no payload, a nuvem liga (nenhuma FK nelas, MD 3.11.5).
    tef: p.transacoes_tef.map((t) => ({ ...paraColunas(transacoesTef, t), vendaId })),
    pix: p.cobrancas_pix.map((x) => ({ ...paraColunas(cobrancasPix, x), vendaId })),
  };
}

/**
 * O `lote_id` que o item grava e baixa (minúsculas), ou nulo: o que a nuvem não conhece (F3-B14) e o que não é do
 * produto, da variação e do estoque do movimento (ou sem estoque) viram nulo, com o texto e a validade do lote mantidos
 * (F3-B20; PDV 10.10, D126: "como o desconhecido do F3-B14"), e a baixa cai no FEFO. É a mesma conferência do motor
 * (`conferirLotes`, F2-B6), feita antes para o item não citar um lote que não saiu do estoque. Sem movimento
 * (`estoqueId` nulo: a forma B do `venda.cancelada`), só o produto e a variação contam.
 */
export function loteDoItem(
  prep: Pick<DocumentoConferido, 'lotes'>,
  item: Pick<ItemVenda, 'lote_id' | 'produto_id' | 'variacao_id'>,
  estoqueId: string | null,
): string | null {
  if (!item.lote_id) return null;
  const id = minusculo(item.lote_id);
  const lote = prep.lotes.get(id);
  const valido =
    lote !== undefined &&
    lote.produtoId === minusculo(item.produto_id) &&
    lote.variacaoId === (item.variacao_id ? minusculo(item.variacao_id) : null) &&
    (estoqueId === null || lote.estoqueId === null || lote.estoqueId === minusculo(estoqueId));
  return valido ? id : null;
}

/** O `vendedor_id` gravado é o que o caixa mandou na linha ou nulo (F3-B28); outro → `AGREGADO_DIVERGENTE`. */
function conferirVendedorGravado(
  tabela: string,
  g: Linha & { id: string },
  l: Pick<LinhasVenda, 'vendedoresDoCaixa'>,
): void {
  const gravado = (g.vendedorId ?? null) as string | null;
  if (gravado !== null && gravado !== l.vendedoresDoCaixa.get(minusculo(g.id))) {
    throw agregadoDivergente(tabela, g.id, ['vendedorId']);
  }
}

/** Colunas que a nuvem preenche ou que mudam depois da finalização (cancelamento, fiscal, devolução): fora do reenvio. */
const IGNORAR_VENDA_FINALIZADA = [
  'status',
  'statusFiscal',
  'devolucao',
  'custoTotal',
  'canceladaEm',
  'canceladaPorId',
  'cancelamentoAutorizadoPorId',
  'motivoCancelamento',
  'cancelamentoOrigem',
  'relogioConfiavel',
];
const IGNORAR_ITEM = ['custoUnitario', 'comissaoPct', 'valorComissao', 'quantidadeDevolvida'];
/** O `status` do pagamento muda com o cancelamento da forma A (`estornado`); a conta financeira é da nuvem. */
const IGNORAR_PAGAMENTO_FINALIZADA = ['status', 'contaFinanceiraId'];

/** As linhas gravadas de uma tabela da venda são as mesmas do payload (pelo `id`), com o mesmo conteúdo. */
function conferirConjunto(
  tabela: string,
  gravadas: ReadonlyArray<Linha & { id: string }>,
  novas: readonly Linha[],
  ignorar: readonly string[] = [],
): void {
  const porId = new Map(gravadas.map((g) => [g.id, g]));
  for (const n of novas) {
    const gravada = porId.get(String(n.id));
    const divergentes = gravada ? colunasDivergentes(gravada, n, ignorar) : ['id'];
    if (divergentes.length) throw agregadoDivergente(tabela, String(n.id), divergentes);
  }
  const sobra = gravadas.find((g) => !novas.some((n) => n.id === g.id));
  if (sobra) throw agregadoDivergente(tabela, sobra.id, ['id']);
}

/**
 * Camada 2 da idempotência (SYNC 8.4) para a venda que já existe: cabeçalho e todas as linhas. `ignorar` são as
 * colunas que mudam depois do evento (as da finalização por padrão; a forma B do `venda.cancelada` passa as dela).
 */
export async function conferirVendaGravada(
  tx: DbEmpresa,
  gravada: Linha & { id: string },
  l: LinhasVenda,
  ignorar: { venda: readonly string[]; pagamento: readonly string[] } = {
    venda: IGNORAR_VENDA_FINALIZADA,
    pagamento: IGNORAR_PAGAMENTO_FINALIZADA,
  },
): Promise<void> {
  const divergentes = colunasDivergentes(gravada, l.venda, [...ignorar.venda, 'vendedorId']);
  if (divergentes.length) throw agregadoDivergente('vendas', gravada.id, divergentes);
  // O vendedor (F3-B28), como o lote: o gravado é o que o caixa mandou ou nulo (anulado por não valer na gravação).
  conferirVendedorGravado('vendas', gravada, l);
  const id = gravada.id;
  const itens = await tx.select().from(itensVenda).where(eq(itensVenda.vendaId, id));
  conferirConjunto('itens_venda', itens, l.itens, [...IGNORAR_ITEM, 'loteId', 'vendedorId']);
  for (const g of itens) conferirVendedorGravado('itens_venda', g, l);
  // O lote do item (F3-B14, F3-B20): o gravado é o que o caixa mandou ou nulo (a nuvem anulou o desconhecido ou o de
  // outro estoque). Recalcular pelo cadastro de hoje faria o reenvio divergir quando a loja troca de estoque ou o
  // lote passa a existir; o texto e a validade do lote continuam conferidos acima.
  for (const g of itens) {
    if (g.loteId !== null && g.loteId !== l.lotesDoCaixa.get(minusculo(g.id))) {
      throw agregadoDivergente('itens_venda', g.id, ['loteId']);
    }
  }
  const idsItens = itens.map((i) => i.id);
  const complementos = idsItens.length
    ? await tx
        .select()
        .from(itensVendaComplementos)
        .where(inArray(itensVendaComplementos.itemVendaId, idsItens))
    : [];
  conferirConjunto('itens_venda_complementos', complementos, l.complementos);
  const pagamentos = await tx.select().from(pagamentosVenda).where(eq(pagamentosVenda.vendaId, id));
  conferirConjunto('pagamentos_venda', pagamentos, l.pagamentos, ignorar.pagamento);
  const idsPagamentos = pagamentos.map((pg) => pg.id);
  const parcelas = idsPagamentos.length
    ? await tx.select().from(parcelasVenda).where(inArray(parcelasVenda.pagamentoVendaId, idsPagamentos))
    : [];
  conferirConjunto('parcelas_venda', parcelas, l.parcelas);
  // TEF e PIX mudam de status depois (confirmação, cancelamento da forma A): só o que veio do caixa na venda conta.
  // A transação de cancelamento que o `venda.cancelada` A ligou à venda não veio neste documento: fica fora da sobra.
  const tefDoDocumento = new Set(l.tef.map((t) => t.id));
  const tef = (await tx.select().from(transacoesTef).where(eq(transacoesTef.vendaId, id))).filter(
    (t) => t.operacao !== 'cancelamento' || tefDoDocumento.has(t.id),
  );
  conferirConjunto('transacoes_tef', tef, l.tef, ['status', 'confirmadaEm', 'desfeitaEm', 'canceladaEm']);
  const pix = await tx.select().from(cobrancasPix).where(eq(cobrancasPix.vendaId, id));
  conferirConjunto('cobrancas_pix', pix, l.pix, ['status', 'pagaEm', 'valorDevolvido', 'devolvidaEm']);
}

// ---------------------------------------------------------------- estoque

/** O item baixa o próprio produto (SYNC 10.2 "Quem baixa"), pelo cadastro **atual** da nuvem. */
function baixaPropria(cad: CadastrosEstoque, item: ItemVenda): boolean {
  const p = cad.produtos.get(minusculo(item.produto_id))!;
  return p.controlaEstoque && !TIPOS_SEM_BAIXA_PROPRIA.includes(p.tipo) && !item.componentes_estoque.length;
}

/**
 * O que um complemento escolhido faz no estoque e no custo (F3-B14; MD 3.6.8; SYNC 10.2), pelo cadastro **atual** da
 * nuvem (`produtos_complementos` e o produto vinculado, como o `controla_estoque` do item):
 * - `nenhuma`: livre, sem `baixa_estoque`, desconhecido (`complemento_id` nulo ou que a nuvem não tem), do item
 *   cancelado, ou de um evento que nasceu na v1 (a v1 nunca baixou complemento: o upcast não muda o que ela faz);
 * - `ficha`: a linha traz a `componentes_estoque` (o vinculado Produzido, calculada no caixa): os insumos que controlam
 *   estoque baixam como `BAIXA_INSUMO`, os outros entram no custo pelo de referência (T22), como a ficha do item;
 * - `propria`: o vinculado tem saldo próprio (controla estoque e não é `kit`, `produzido` nem `servico`): `VENDA_PDV`
 *   de quantidade do item × quantidade do complemento × `quantidade_baixa`;
 * - `referencia`: o vinculado não baixa (não controla estoque, ou é Produzido sem a ficha no payload): só o custo de
 *   referência dele (`preco_custo` × a mesma quantidade, 2 casas).
 */
export type BaixaComplemento =
  | { tipo: 'nenhuma' }
  | { tipo: 'ficha' }
  | { tipo: 'propria' | 'referencia'; produtoId: string; quantidade: string };

export function baixaDoComplemento(
  versaoOrigem: number,
  item: Pick<ItemVenda, 'quantidade' | 'cancelado'>,
  linha: Pick<ComplementoVenda, 'quantidade' | 'componentes_estoque'>,
  complemento: ComplementoNuvem | undefined,
  cad: Pick<CadastrosEstoque, 'produtos'>,
): BaixaComplemento {
  if (versaoOrigem < 2 || item.cancelado || !complemento?.baixaEstoque || !complemento.produtoId)
    return { tipo: 'nenhuma' };
  if (linha.componentes_estoque.length) return { tipo: 'ficha' };
  const quantidade = decTexto(
    dec(item.quantidade)
      .times(dec(linha.quantidade ?? '1'))
      .times(dec(complemento.quantidadeBaixa)),
    3,
  );
  // A conta que arredonda a zero (item fracionado × baixa mínima) não tem o que baixar nem custo.
  if (dec(quantidade).isZero()) return { tipo: 'nenhuma' };
  const vinculado = cad.produtos.get(minusculo(complemento.produtoId))!;
  const propria = vinculado.controlaEstoque && !TIPOS_SEM_BAIXA_PROPRIA.includes(vinculado.tipo);
  return { tipo: propria ? 'propria' : 'referencia', produtoId: vinculado.id, quantidade };
}

/** Os complementos da venda com o item dono e o que cada um faz no estoque (`baixaDoComplemento`). */
export interface ComplementoDaVenda {
  linha: ComplementoVenda;
  itemId: string;
  baixa: BaixaComplemento;
}

function complementosDaVenda(
  ctx: Pick<ContextoHandler, 'versaoOrigem'>,
  p: PayloadVendaFinalizadaV2,
  prep: Pick<VendaPreparada, 'complementos' | 'cadastros'>,
): ComplementoDaVenda[] {
  const itens = new Map(p.itens_venda.map((i) => [minusculo(i.id), i]));
  return p.itens_venda_complementos.map((linha) => {
    const itemId = minusculo(linha.item_venda_id);
    const complemento = linha.complemento_id
      ? prep.complementos.get(minusculo(linha.complemento_id))
      : undefined;
    return {
      linha,
      itemId,
      baixa: baixaDoComplemento(ctx.versaoOrigem, itens.get(itemId)!, linha, complemento, prep.cadastros),
    };
  });
}

/**
 * A pessoa do empréstimo de cascos (F3-B39): a da linha do `vasilhames`, que o contrato exige com `emprestados > 0`
 * (desde a v1), com o alias resolvido para a definitiva (MD 3.5.2; o cliente mesclado no ERP).
 */
const pessoaDoComodato = (prep: VendaPreparada, x: { pessoa_id?: string | null }): string =>
  resolverPessoa(prep, x.pessoa_id)!;

/**
 * Os empréstimos de cascos da venda em `movimentos_comodato` (F3-B39; D201): um por pessoa e casco (o mesmo casco
 * repetido no bloco soma no `lancarComodato`), também do casco que não controla estoque, com a loja e o terminal do
 * caixa e a data da venda.
 */
function emprestimosDaVenda(ctx: ContextoHandler, p: PayloadVendaFinalizadaV2, prep: VendaPreparada) {
  const v = p.vendas;
  return p.vasilhames
    .filter((x) => x.emprestados > 0)
    .map((x) => ({
      pessoaId: pessoaDoComodato(prep, x),
      produtoVasilhameId: minusculo(x.produto_vasilhame_id),
      lojaId: ctx.terminal.lojaId,
      quantidade: decTexto(x.emprestados, 3),
      tipo: 'emprestimo' as const,
      documentoTipo: 'venda' as const,
      documentoId: minusculo(v.id),
      terminalId: ctx.terminal.terminalId,
      operadorId: v.operador_id,
      eventoId: ctx.evento.evento_id,
      ocorridoEm: new Date(v.finalizada_em!),
    }));
}

/** As linhas de movimento do documento (antes de somar as iguais e travar, `lancarDocumento`). */
function montarMovimentos(
  ctx: ContextoHandler,
  p: PayloadVendaFinalizadaV2,
  prep: VendaPreparada,
  complementos: readonly ComplementoDaVenda[],
): NovoMovimento[] {
  const { cadastros: cad } = prep;
  const v = p.vendas;
  const finalizada = new Date(v.finalizada_em!);
  // F3-B51 (D232): na baixa interna que nasceu na v3, as saídas da mercadoria (item, componente do combo, casco cobrado,
  // insumo da ficha e complemento) saem como `BAIXA_INTERNA`; os vazios e o comodato ficam com o tipo próprio. A v1 e a
  // v2 continuam como venda, também no Reprocessar.
  const baixaInterna = ctx.versaoOrigem >= 3 && prep.baixaInterna.situacao === 'baixa_interna';
  const saida = (tipo: 'VENDA_PDV' | 'VASILHAME_VENDIDO' | 'BAIXA_INSUMO') =>
    baixaInterna ? 'BAIXA_INTERNA' : tipo;
  const precisaTipo = (id: string | null, nome: string): string => {
    if (!id) throw new Error(`Empresa sem o tipo de estoque ${nome}`);
    return id;
  };
  const base = {
    estoqueId: prep.estoqueId,
    lojaId: ctx.terminal.lojaId,
    usuarioId: v.operador_id,
    documentoTipo: 'venda' as const,
    documentoId: v.id,
    dataMovimento: finalizada,
    terminalId: ctx.terminal.terminalId,
    eventoId: ctx.evento.evento_id,
    pessoaId: prep.clienteId,
  };
  const linhas: NovoMovimento[] = [];
  for (const item of p.itens_venda) {
    if (item.cancelado) continue;
    const produto = cad.produtos.get(minusculo(item.produto_id))!;
    for (const c of item.componentes_estoque) {
      const insumo = cad.produtos.get(minusculo(c.produto_id))!;
      if (!insumo.controlaEstoque) continue;
      linhas.push({
        ...base,
        produtoId: c.produto_id,
        variacaoId: c.variacao_id ?? null,
        tipoEstoqueId: precisaTipo(cad.tipoEstoquePadraoId, 'padrão'),
        tipoMovimento: saida('BAIXA_INSUMO'),
        quantidade: decTexto(dec(c.quantidade).neg(), 3),
        custoReferencia: insumo.precoCusto,
        precoVenda: null,
        documentoItemId: item.id,
        unidadeDocumento: insumo.sigla,
      });
    }
    if (!baixaPropria(cad, item)) continue;
    // Embalagem lida (fardo de 12): a quantidade já vem em unidades base; o código dá a sigla e o fator (SYNC 10.2).
    const codigo = item.codigo_barras_id
      ? cad.codigosBarras.get(minusculo(item.codigo_barras_id))
      : undefined;
    const doProduto = codigo && codigo.produtoId === minusculo(item.produto_id) ? codigo : undefined;
    linhas.push({
      ...base,
      produtoId: item.produto_id,
      variacaoId: item.variacao_id ?? null,
      tipoEstoqueId: precisaTipo(cad.tipoEstoquePadraoId, 'padrão'),
      tipoMovimento: saida(item.vasilhame_item_origem_id ? 'VASILHAME_VENDIDO' : 'VENDA_PDV'),
      quantidade: decTexto(dec(item.quantidade).neg(), 3),
      custoReferencia: produto.precoCusto,
      precoVenda: item.preco_unitario,
      documentoItemId: item.id,
      // F3-B20 (D76): o lote informado (o que a nuvem não conhece e o de outro produto, variação ou estoque viram nulo,
      // como no item) ou, sem o id, o achado pelo texto; nenhum, a baixa cai no FEFO.
      loteId: item.lote_id
        ? loteDoItem(prep, item, prep.estoqueId)
        : (prep.lotesPeloTexto.get(minusculo(item.id)) ?? null),
      unidadeDocumento: doProduto ? (doProduto.sigla ?? produto.sigla) : produto.sigla,
      fator: doProduto ? doProduto.fator : '1',
    });
  }
  // F3-B14: o complemento baixa como item próprio do documento (`documento_item_id` = a linha dele, T4), depois dos
  // itens. A ficha do vinculado Produzido vem calculada do caixa (já multiplicada), como a do item.
  for (const { linha, baixa } of complementos) {
    if (baixa.tipo === 'ficha') {
      for (const c of linha.componentes_estoque) {
        const insumo = cad.produtos.get(minusculo(c.produto_id))!;
        if (!insumo.controlaEstoque) continue;
        linhas.push({
          ...base,
          produtoId: c.produto_id,
          variacaoId: c.variacao_id ?? null,
          tipoEstoqueId: precisaTipo(cad.tipoEstoquePadraoId, 'padrão'),
          tipoMovimento: saida('BAIXA_INSUMO'),
          quantidade: decTexto(dec(c.quantidade).neg(), 3),
          custoReferencia: insumo.precoCusto,
          precoVenda: null,
          documentoItemId: linha.id,
          unidadeDocumento: insumo.sigla,
        });
      }
    } else if (baixa.tipo === 'propria') {
      const vinculado = cad.produtos.get(baixa.produtoId)!;
      linhas.push({
        ...base,
        produtoId: baixa.produtoId,
        variacaoId: null,
        tipoEstoqueId: precisaTipo(cad.tipoEstoquePadraoId, 'padrão'),
        tipoMovimento: saida('VENDA_PDV'),
        quantidade: decTexto(dec(baixa.quantidade).neg(), 3),
        custoReferencia: vinculado.precoCusto,
        // O preço do complemento está no item (`preco_unitario` + Σ adicionais, PDV 10.2): o movimento não o divide.
        precoVenda: null,
        documentoItemId: linha.id,
        unidadeDocumento: vinculado.sigla,
      });
    }
  }
  for (const x of p.vasilhames) {
    const casco = cad.produtos.get(minusculo(x.produto_vasilhame_id))!;
    if (x.emprestados > 0 && casco.controlaEstoque) {
      // F3-B39 (D200): o casco emprestado sai da loja junto com o cheio, do tipo padrão (o do casco cobrado), e não da
      // pilha de vazios; ao custo médio da linha, sem entrar no custo da venda (item derivado, como os vazios).
      linhas.push({
        ...base,
        produtoId: x.produto_vasilhame_id,
        variacaoId: null,
        tipoEstoqueId: precisaTipo(cad.tipoEstoquePadraoId, 'padrão'),
        tipoMovimento: 'VASILHAME_EMPRESTADO',
        quantidade: decTexto(dec(x.emprestados).neg(), 3),
        custoUnitario: null,
        custoReferencia: casco.precoCusto,
        precoVenda: null,
        documentoItemId: itemDerivadoDocumento(v.id, 'vasilhames'),
        pessoaId: pessoaDoComodato(prep, x),
        unidadeDocumento: casco.sigla,
      });
    }
    if (x.devolvidos <= 0 || !casco.controlaEstoque) continue;
    linhas.push({
      ...base,
      produtoId: x.produto_vasilhame_id,
      variacaoId: null,
      tipoEstoqueId: precisaTipo(cad.tipoEstoqueVasilhameVazioId, 'vasilhame_vazio'),
      tipoMovimento: 'VASILHAME_DEVOLVIDO',
      quantidade: decTexto(x.devolvidos, 3),
      // Entrada dos vazios ao custo médio da linha (ou ao de referência do casco): não traz custo novo.
      custoUnitario: null,
      custoReferencia: casco.precoCusto,
      precoVenda: null,
      documentoItemId: itemDerivadoDocumento(v.id, 'vasilhames'),
      pessoaId: resolverPessoa(prep, x.pessoa_id) ?? prep.clienteId,
      unidadeDocumento: casco.sigla,
    });
  }
  return linhas;
}

// ---------------------------------------------------------------- aplicar

/** Σ custo de referência (`preco_custo × quantidade`, 2 casas) dos insumos de uma ficha que não controlam estoque. */
function referenciaDaFicha(
  componentes: ReadonlyArray<{ produto_id: string; quantidade: string }>,
  cad: Pick<CadastrosEstoque, 'produtos'>,
): Dec {
  let soma = dec(0);
  for (const c of componentes) {
    const insumo = cad.produtos.get(minusculo(c.produto_id))!;
    if (!insumo.controlaEstoque) soma = soma.plus(decTexto(dec(insumo.precoCusto).times(c.quantidade), 2));
  }
  return soma;
}

/**
 * Custo dos complementos por item (F3-B14; SYNC 10.2), em minúsculas: Σ `custo_total` dos movimentos de cada linha
 * (`custoPorItem` pelo id dela) mais o de referência do que não baixa — o insumo da ficha sem controle de estoque e o
 * vinculado sem saldo próprio (`referencia`), 2 casas como o `custo_total` do movimento. O livre e o sem baixa não têm
 * custo.
 */
export function custoDosComplementos(
  complementos: readonly ComplementoDaVenda[],
  cad: Pick<CadastrosEstoque, 'produtos'>,
  custoPorItem: ReadonlyMap<string, string>,
): Map<string, Dec> {
  const porItem = new Map<string, Dec>();
  for (const { linha, itemId, baixa } of complementos) {
    let custo: Dec;
    if (baixa.tipo === 'nenhuma') continue;
    if (baixa.tipo === 'ficha') {
      custo = dec(custoPorItem.get(minusculo(linha.id))).plus(
        referenciaDaFicha(linha.componentes_estoque, cad),
      );
    } else if (baixa.tipo === 'propria') {
      custo = dec(custoPorItem.get(minusculo(linha.id)));
    } else {
      custo = dec(decTexto(dec(cad.produtos.get(baixa.produtoId)!.precoCusto).times(baixa.quantidade), 2));
    }
    porItem.set(itemId, (porItem.get(itemId) ?? dec(0)).plus(custo));
  }
  return porItem;
}

/**
 * Custo de cada item (SYNC 10.2, T22), na ordem de `itens`, e o `vendas.custo_total` (2 casas): Σ `custo_total` dos
 * movimentos do item (`custoPorItem`) ÷ quantidade (4 casas). No item com ficha (`componentes_estoque`), o insumo que
 * não controla estoque não baixa, mas entra pelo custo de referência (`preco_custo × quantidade`, 2 casas como o
 * `custo_total` do movimento): sem isso a caipirinha com cachaça controlada e limão sem controle ficava só com o custo
 * da cachaça e a margem saía inflada. O item sem nenhuma baixa e sem ficha fica com o `preco_custo` do cadastro; o
 * cancelado, sem custo (nulo) e fora do total. O custo dos complementos do item (`custoDosComplementos`, F3-B14) soma
 * antes da divisão: a porção com 2 molhos custa a porção mais os molhos.
 */
export function custoDosItens(
  itens: readonly ItemVenda[],
  cad: Pick<CadastrosEstoque, 'produtos'>,
  custoPorItem: ReadonlyMap<string, string>,
  custoComplementos: ReadonlyMap<string, Dec> = new Map(),
): { unitarios: Array<string | null>; total: string } {
  let total = dec(0);
  const unitarios = itens.map((item) => {
    if (item.cancelado) return null;
    const movimentos = custoPorItem.get(minusculo(item.id));
    const complementos = custoComplementos.get(minusculo(item.id));
    let soma: Dec;
    if (item.componentes_estoque.length) {
      soma = dec(movimentos).plus(referenciaDaFicha(item.componentes_estoque, cad));
    } else if (movimentos !== undefined) {
      soma = dec(movimentos);
    } else {
      const referencia = decTexto(cad.produtos.get(minusculo(item.produto_id))!.precoCusto, 4);
      if (!complementos) {
        total = total.plus(dec(referencia).times(item.quantidade));
        return referencia;
      }
      soma = dec(referencia).times(item.quantidade);
    }
    if (complementos) soma = soma.plus(complementos);
    total = total.plus(soma);
    return decTexto(soma.div(dec(item.quantidade)), 4);
  });
  return { unitarios, total: decTexto(total, 2) };
}

/**
 * Os itens cheios antes dos cascos cobrados (`vasilhame_item_origem_id`, que aponta para o cheio da mesma venda): a
 * FK é conferida no fim de cada comando, e com os itens em blocos o casco num bloco anterior ao do cheio falharia.
 */
export function ordenarCheiosAntes<T extends Linha>(itens: readonly T[]): T[] {
  return [
    ...itens.filter((i) => !i.vasilhameItemOrigemId),
    ...itens.filter((i) => !!i.vasilhameItemOrigemId),
  ];
}

/**
 * Teto de parâmetros por comando do protocolo do PostgreSQL (o contador do `Bind` é de 16 bits; ver
 * `LINHAS_POR_COMANDO` em `movimentos.ts`): uma venda com uns 1100 itens completos (57 parâmetros cada) passava dele
 * num `INSERT` só e caía em `ERRO_INTERNO` a cada reenvio.
 */
const PARAMETROS_POR_COMANDO = 65_535;

/**
 * `INSERT` das linhas de uma tabela da venda em blocos, na mesma transação: até `LINHAS_POR_COMANDO` linhas e nunca
 * mais linhas que o teto de parâmetros dividido pelas colunas da tabela (cada coluna informada é um parâmetro).
 */
async function inserirEmBlocos(tx: DbEmpresa, tabela: PgTable, linhas: readonly Linha[]): Promise<void> {
  const porComando = Math.min(
    LINHAS_POR_COMANDO,
    Math.floor(PARAMETROS_POR_COMANDO / Object.keys(getTableColumns(tabela)).length),
  );
  for (let i = 0; i < linhas.length; i += porComando) {
    await tx.insert(tabela).values(linhas.slice(i, i + porComando) as never);
  }
}

/**
 * `INSERT` do documento da venda (cabeçalho e linhas), um comando por tabela (em blocos, `inserirEmBlocos`), na ordem
 * das FKs: o casco cobrado aponta para o item cheio da mesma venda (`ordenarCheiosAntes`), o complemento para o item,
 * o pagamento para TEF e PIX e a parcela para o pagamento.
 */
export async function gravarLinhasVenda(tx: DbEmpresa, linhas: LinhasVenda): Promise<void> {
  await tx.insert(vendas).values(linhas.venda as typeof vendas.$inferInsert);
  await inserirEmBlocos(tx, itensVenda, ordenarCheiosAntes(linhas.itens));
  await inserirEmBlocos(tx, itensVendaComplementos, linhas.complementos);
  await inserirEmBlocos(tx, transacoesTef, linhas.tef);
  await inserirEmBlocos(tx, cobrancasPix, linhas.pix);
  await inserirEmBlocos(tx, pagamentosVenda, linhas.pagamentos);
  await inserirEmBlocos(tx, parcelasVenda, linhas.parcelas);
}

/**
 * Faixa da renumeração (SYNC 11.4, 13.1; T27 da 1C): "Aplicar com novo número" grava a venda a partir daqui, no topo do
 * espaço do caixa, e não no "próximo livre" logo acima do último número usado. O terminal ativo continua contando
 * pela sequência local dele: o número logo acima do último usado é justamente a próxima venda dele, que colidiria de
 * novo (e a renumerada empurraria `numeracoes` para a faixa do terminal). Nove milhões de vendas num caixa são
 * décadas de balcão. A faixa não entra em `numeracoes`, que continua sendo o último número **do PDV** (base da
 * ativação seguinte, 13.3).
 */
export const INICIO_FAIXA_RENUMERACAO = 9_000_000;

export interface Renumeracao<P extends DocumentoVendaCaixa> {
  payload: P;
  /** `avancaNumeracao`: o número do PDV está dentro da margem do caixa e entra em `numeracoes` (decisão 212). */
  original: { numero: number; exibicao: string; avancaNumeracao: boolean };
  novo: { numero: number; exibicao: string };
}

/**
 * "Aplicar com novo número" (SYNC 11.4, 13.1): o documento com o próximo número livre da faixa de renumeração do
 * caixa e o número do PDV guardado em `vendas.observacao` (e no `resultado`/auditoria de quem chama). Roda no `aplicar`,
 * sob a trava 7300001: dois "Aplicar com novo número" de terminais diferentes do mesmo caixa não pegam o mesmo
 * número. O payload gravado em `eventos_recebidos` não muda (é o que o PDV mandou).
 */
export async function renumerarVenda<P extends DocumentoVendaCaixa>(
  { tx, terminal }: Pick<ContextoHandler, 'tx' | 'terminal'>,
  p: P,
): Promise<Renumeracao<P>> {
  const v = p.vendas;
  const { rows } = await tx.execute<{ n: string }>(sql`
    select (greatest(coalesce(max(numero), 0), ${INICIO_FAIXA_RENUMERACAO}::bigint) + 1)::text as n
      from vendas
     where loja_id = ${v.loja_id} and numero_caixa = ${v.numero_caixa} and numero > ${INICIO_FAIXA_RENUMERACAO}`);
  // Contado em `bigint` (decisão 212): o próximo número só vale se couber na exibição; acima, a recusa é explícita
  // (com `Number` acima de 2^53 dois números vizinhos viram o mesmo e a gravação colidiria em silêncio).
  const proximo = BigInt(rows[0]!.n);
  // `L01-C02-000123` → `L01-C02-9000001`: só a parte numérica do fim muda.
  const exibicao = /\d+$/.test(v.numero_exibicao)
    ? v.numero_exibicao.replace(/\d+$/, proximo.toString().padStart(6, '0'))
    : proximo.toString();
  // Código próprio: com o `NUMERO_VENDA_*` a fila ofereceria de novo a ação, que falharia sempre.
  if (proximo > BigInt(NUMERO_VENDA_MAXIMO)) {
    throw new ErroRegraEvento(
      CODIGO_RENUMERACAO_SEM_NUMERO,
      'A faixa de renumeração do caixa não tem mais número que caiba no limite do número da venda.',
      { proximo_numero: proximo.toString(), numero_maximo: NUMERO_VENDA_MAXIMO },
    );
  }
  if (exibicao.length > 20) {
    throw new ErroRegraEvento(
      CODIGO_RENUMERACAO_SEM_NUMERO,
      'O número exibido da venda renumerada passaria de 20 caracteres.',
      { proximo_numero: proximo.toString(), numero_exibicao: exibicao },
    );
  }
  const numero = Number(proximo);
  const avancaNumeracao = dentroDaMargem(
    v.numero,
    await ultimoNumeroConhecido(tx, terminal.caixaId, 'venda'),
  );
  const motivo = avancaNumeracao ? 'número já usado por outra venda' : 'número fora da sequência do caixa';
  const nota = `Número original do caixa: ${v.numero_exibicao} (renumerada na nuvem, ${motivo}).`;
  const observacao = [nota, v.observacao].filter(Boolean).join(' ').slice(0, 500);
  return {
    payload: { ...p, vendas: { ...v, numero, numero_exibicao: exibicao, observacao } },
    original: { numero: v.numero, exibicao: v.numero_exibicao, avancaNumeracao },
    novo: { numero, exibicao },
  };
}

/** Campos do `resultado` da venda renumerada (o PDV recebe em `eventos_resolvidos`; a auditoria guarda os dois). */
export function resultadoRenumeracao(r: Renumeracao<DocumentoVendaCaixa> | null): Record<string, unknown> {
  return r
    ? {
        numero_original: r.original.numero,
        numero_exibicao_original: r.original.exibicao,
        numero: r.novo.numero,
        numero_exibicao: r.novo.exibicao,
      }
    : {};
}

/** SYNC 10.2, 13.1: o maior número já visto do caixa, gravado por quem o usou (`greatest`; cria a linha se faltar). */
export async function avancarNumeracao({ tx, terminal }: ContextoHandler, numero: number): Promise<void> {
  await tx.execute(sql`
    insert into numeracoes (tipo, loja_id, caixa_id, ultimo_numero, dono, ultimo_atualizado_por_terminal_id)
    values ('venda', ${terminal.lojaId}, ${terminal.caixaId}, ${numero}, 'terminal', ${terminal.terminalId})
    on conflict (tipo, loja_id, caixa_id, modelo, serie, ambiente) where excluido_em is null
    do update set ultimo_numero = excluded.ultimo_numero,
                  ultimo_atualizado_por_terminal_id = excluded.ultimo_atualizado_por_terminal_id
     where numeracoes.ultimo_numero < excluded.ultimo_numero`);
}

/**
 * SYNC 10.2: o documento do caixa (venda, devolução de cascos) baixou ou deu entrada no estoque atual da loja porque
 * o do contexto não vale (deixou de valer ou não é da loja). Um alerta aberto por terminal e estoque; devolve se ele é
 * novo.
 */
export async function alertarEstoqueContexto(
  { tx, terminal }: Pick<ContextoHandler, 'tx' | 'terminal'>,
  estoque: EstoqueEscolhido,
  registro: { entidade: string; registroId: string; documento: string },
): Promise<boolean> {
  if (!estoque.estoqueContextoInvalido) return false;
  const caixa = String(terminal.numeroCaixa).padStart(2, '0');
  return gravarAlerta(tx, {
    tipo: ALERTA_ESTOQUE_CONTEXTO_INVALIDO,
    severidade: 'aviso',
    titulo: `Caixa ${caixa} ${registro.documento} com um estoque que não vale para a loja`,
    mensagem:
      'O estoque informado pelo caixa foi excluído ou desativado, ou não é nem foi o estoque desta loja; o movimento ' +
      'foi lançado no estoque atual da loja. Confira o vínculo de estoque da loja e a sincronização do terminal.',
    lojaId: terminal.lojaId,
    entidade: registro.entidade,
    registroId: registro.registroId,
    dados: { estoque_contexto_id: estoque.estoqueContextoInvalido, estoque_usado_id: estoque.estoqueId },
    chaveDeduplicacao: `estoque_contexto_invalido:${terminal.terminalId}:${estoque.estoqueContextoInvalido}`,
  });
}

const ROTULOS_DIFERENCA: Record<DiferencaVenda['regra'], string> = {
  pagamentos: 'pagamentos × total',
  troco: 'troco',
  subtotal_bruto: 'subtotal bruto',
  valor_liquido: 'valor líquido de item',
  kit: 'valor do combo',
};

async function aplicarVenda(ctx: ContextoHandler, original: PayloadVendaFinalizadaV2, prep: VendaPreparada) {
  const { tx, terminal } = ctx;
  const renumeracao = ctx.novoNumero ? await renumerarVenda(ctx, original) : null;
  const p = renumeracao?.payload ?? original;
  const v = p.vendas;
  const linhas = montarLinhas(ctx, p, prep, prep.estoqueId);
  const [gravada] = await tx.select().from(vendas).where(eq(vendas.id, v.id));
  if (gravada) {
    await conferirVendaGravada(tx, gravada, linhas);
    return { venda_id: gravada.id, ja_existia: true };
  }

  // F3-B42 (SYNC 14.4): os vales dos pagamentos em vale da venda v3 travados antes de qualquer outra escrita (o vale
  // antes do estoque e da reserva); a v1 e a v2 não baixam vale (`pagamentosComVale` vazio).
  const comVale = pagamentosComVale(ctx, p.pagamentos_venda);
  const valesTravados = await travarValesDaVenda(tx, comVale);
  // Estoque antes do documento (C6a): o custo de cada item já entra no INSERT, sem UPDATE na venda finalizada.
  const complementos = complementosDaVenda(ctx, p, prep);
  const doc = await lancarDocumento(tx, montarMovimentos(ctx, p, prep, complementos));
  const compensacoes = await compensarDefinir(tx, doc.movimentos);
  // F3-B39: o empréstimo de cascos no saldo do cliente (o alerta do comodato negativo e a relevância `comodato` juntos).
  const comodato = await lancarComodato(tx, emprestimosDaVenda(ctx, p, prep));
  const custos = custoDosItens(
    p.itens_venda,
    prep.cadastros,
    doc.custoPorItem,
    custoDosComplementos(complementos, prep.cadastros, doc.custoPorItem),
  );
  const custo = custos.total;
  // F3-B28: a comissão prevista entra no próprio INSERT (o item finalizado é imutável), em qualquer versão com vendedor.
  const comissoes = comissoesDosItens(p.itens_venda, linhas, prep);
  const itens = linhas.itens.map((linha, n) => ({
    ...linha,
    custoUnitario: custos.unitarios[n] ?? null,
    ...comissoes[n],
  }));
  await gravarLinhasVenda(tx, { ...linhas, venda: { ...linhas.venda, custoTotal: custo }, itens });
  // F3-B51 (D238): o `tipo_forma` que classificou a venda (lido no `preparar`, sem trava) relido com a linha da forma
  // presa pela FK dos pagamentos; mudou no meio, a transação do evento é refeita.
  await conferirTiposFormaInalterados(tx, prep.baixaInterna.tiposForma);
  // O número que o PDV usou, mesmo na venda renumerada (a faixa da renumeração fica fora de `numeracoes`), salvo o
  // que estava acima da margem do caixa (decisão 212).
  if (!renumeracao || renumeracao.original.avancaNumeracao)
    await avancarNumeracao(ctx, original.vendas.numero);
  // F3-B42: a utilização de cada vale (ou o `VALE_DESCONHECIDO`), a reserva consumida e o saldo pela soma.
  const valesDaVenda = comVale.length
    ? await lancarValesDaVenda(
        ctx,
        {
          id: v.id,
          numeroExibicao: v.numero_exibicao,
          operadorId: v.operador_id,
          ocorridoEm: new Date(v.finalizada_em ?? v.iniciada_em),
        },
        comVale,
        valesTravados,
      )
    : null;
  // F3-B43 (SYNC 9.16): a venda que paga com o vale de uma troca imediata é a venda nova dela.
  const trocasLigadas = comVale.length ? await vincularTrocasImediatas(tx, v.id, comVale) : 0;

  const caixa = String(terminal.numeroCaixa).padStart(2, '0');
  // F3-B44 (SYNC 9.16; D217): as trocas desta venda registradas em outro caixa antes de ela chegar
  // (`TROCA_ORIGEM_DESCONHECIDA`) acertam agora a `quantidade_devolvida`, o `vendas.devolucao` e a projeção do caixa.
  const acerto = await acertarTrocasDaVenda(tx, minusculo(v.id), {
    lojaId: terminal.lojaId,
    caixa,
    numeroExibicao: v.numero_exibicao,
  });
  const alertasGerados: string[] = [...(valesDaVenda?.alertas ?? []), ...(acerto?.alertas ?? [])];
  if (
    await alertarEstoqueContexto(ctx, prep, { entidade: 'vendas', registroId: v.id, documento: 'vendeu' })
  ) {
    alertasGerados.push(ALERTA_ESTOQUE_CONTEXTO_INVALIDO);
  }
  // SYNC 15.1: o saldo final de cada linha (o último movimento dela, depois das compensações).
  const finais = new Map<string, MovimentoDoDocumento>();
  for (const m of [...doc.movimentos, ...compensacoes]) {
    const l = m.linha;
    finais.set(`${l.estoqueId}|${l.produtoId}|${l.variacaoId ?? ''}|${l.tipoEstoqueId}`, m);
  }
  let negativos = 0;
  for (const m of finais.values()) {
    if (!dec(m.saldoPosterior).lt(0)) continue;
    const l = m.linha;
    const produto = prep.cadastros.produtos.get(l.produtoId)!;
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_ESTOQUE_NEGATIVO,
      severidade: 'aviso',
      titulo: `Estoque negativo: ${produto.nome}`.slice(0, 150),
      mensagem: `O saldo ficou em ${Number(m.saldoPosterior).toLocaleString('pt-BR')} ${produto.sigla} depois de uma venda do caixa ${caixa}. Confira a contagem ou lance a entrada que falta.`,
      lojaId: terminal.lojaId,
      entidade: 'produtos',
      registroId: l.produtoId,
      dados: {
        estoque_id: l.estoqueId,
        produto_id: l.produtoId,
        variacao_id: l.variacaoId,
        tipo_estoque_id: l.tipoEstoqueId,
        saldo: m.saldoPosterior,
        venda_id: minusculo(v.id),
      },
      chaveDeduplicacao: `estoque_negativo:${l.estoqueId}:${l.produtoId}:${l.variacaoId ?? ''}`,
    });
    if (novo) negativos++;
  }
  if (negativos) alertasGerados.push(ALERTA_ESTOQUE_NEGATIVO);
  // O comodato negativo e o da pessoa excluída (F3-B39).
  alertasGerados.push(...comodato.tiposAlertas);

  // SYNC 16.2 (conflito 28): o produto excluído ou inativado no ERP antes da venda é aceito, com aviso.
  const finalizadaEm = new Date(v.finalizada_em!).getTime();
  const inativos = new Map<string, CadastroProdutoEstoque>();
  for (const item of p.itens_venda) {
    if (item.cancelado) continue;
    const produto = prep.cadastros.produtos.get(minusculo(item.produto_id))!;
    if (produto.inativoDesde !== null && produto.inativoDesde < finalizadaEm)
      inativos.set(produto.id, produto);
  }
  let inativosNovos = 0;
  for (const produto of inativos.values()) {
    const situacao = produto.excluido ? 'excluído' : 'inativo';
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_PRODUTO_INATIVO_VENDIDO,
      severidade: 'aviso',
      titulo: `Produto ${situacao} vendido: ${produto.nome}`.slice(0, 150),
      mensagem:
        `O caixa ${caixa} vendeu um produto que já estava ${situacao} no ERP (o caixa ainda não tinha recebido a ` +
        'alteração). A venda foi aceita; confira o cadastro e a sincronização do terminal.',
      lojaId: terminal.lojaId,
      entidade: 'produtos',
      registroId: produto.id,
      dados: {
        produto_id: produto.id,
        excluido: produto.excluido,
        inativo_desde: new Date(produto.inativoDesde!).toISOString(),
        venda_id: minusculo(v.id),
        finalizada_em: v.finalizada_em,
      },
      chaveDeduplicacao: `produto_inativo_vendido:${terminal.lojaId}:${produto.id}`,
    });
    if (novo) inativosNovos++;
  }
  if (inativosNovos) alertasGerados.push(ALERTA_PRODUTO_INATIVO_VENDIDO);

  // F2-B34 (SYNC 15.1; D44): o produto com variações vendido sem a variação é aceito (baixa no pai), com o alerta de
  // cadastro da empresa, um aberto por produto (as lojas que venderam entram em `dados.lojas`).
  let semVariacaoNovos = 0;
  for (const [produtoId, s] of prep.semVariacao) {
    const novo = await abrirAlertaCadastro(tx, terminal, {
      tipoAlerta: TIPO_ALERTA_VENDA_SEM_VARIACAO,
      titulo: `Produto com variações vendido sem a variação: ${s.nome}`,
      mensagem:
        `O caixa ${caixa} vendeu ${s.nome} sem a variação (versão do PDV sem a guarda das variações, ou com ` +
        '"Recusa produto com variações no caixa" desligada): a venda foi aceita e o estoque saiu do produto pai. ' +
        'Atualize o PDV e confira o saldo das variações.',
      produtoId,
      variacaoId: s.variacaoDoCodigo,
      detalhes: {
        venda_id: minusculo(v.id),
        item_venda_id: s.itemId,
        codigo_lido: s.codigoLido,
        versao_app: ctx.evento.contexto.versao_app ?? null,
      },
    });
    if (novo) semVariacaoNovos++;
  }
  if (semVariacaoNovos) alertasGerados.push(ALERTA_CADASTRO_PRODUTO);

  // F3-B14 (padrões da Fase 3): os ids dos itens que a nuvem não conhece não recusam a venda; o ERP é avisado.
  alertasGerados.push(...(await alertarIdsDesconhecidos(ctx, v, prep, 'finalizada')));

  // F3-B51 (D233): a baixa interna misturada com forma comum (ou com o tipo do evento diferente do cadastro) entrou como
  // venda; o ERP confere e, se for o caso, cancela.
  if (prep.baixaInterna.situacao === 'misturada') {
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_BAIXA_INTERNA_MISTURADA,
      severidade: 'critico',
      titulo: (
        `Venda ${v.numero_exibicao} do caixa ${caixa}: baixa interna misturada com outra forma; entrou como venda. ` +
        'Confira e, se for o caso, cancele.'
      ).slice(0, 150),
      mensagem:
        'A venda pagou com uma forma de baixa interna (avaria ou consumo) junto com outra forma, ou com o tipo da forma ' +
        'diferente do cadastro. Ela foi gravada como venda comum: o estoque saiu como venda e ela conta nos relatórios ' +
        'de venda. Se era uma baixa interna, cancele a venda e lance a baixa de novo, só com a forma de baixa interna.',
      lojaId: terminal.lojaId,
      entidade: 'vendas',
      registroId: minusculo(v.id),
      dados: {
        venda_id: minusculo(v.id),
        numero_exibicao: v.numero_exibicao,
        pagamentos: prep.baixaInterna.pagamentos,
        versao_origem: ctx.versaoOrigem,
      },
      chaveDeduplicacao: `baixa_interna_misturada:${minusculo(v.id)}`,
    });
    if (novo) alertasGerados.push(ALERTA_BAIXA_INTERNA_MISTURADA);
  }

  // SYNC 9.7 (P6): somas que não fecham não recusam; a venda grava como veio e o ERP é avisado.
  const diferencas = conferirSomasVenda(p);
  if (diferencas.length) {
    const regras = [...new Set(diferencas.map((d) => ROTULOS_DIFERENCA[d.regra]))].join(', ');
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_VENDA_INCONSISTENTE,
      severidade: 'aviso',
      titulo: `Venda ${v.numero_exibicao} com somas que não fecham`,
      mensagem:
        `A venda do caixa ${caixa} foi gravada como veio, mas as contas não fecham (${regras}). ` +
        'Confira a venda no ERP e a versão do app do caixa.',
      lojaId: terminal.lojaId,
      entidade: 'vendas',
      registroId: v.id,
      dados: { venda_id: minusculo(v.id), numero_exibicao: v.numero_exibicao, diferencas },
      chaveDeduplicacao: `venda_inconsistente:${minusculo(v.id)}`,
    });
    if (novo) alertasGerados.push(ALERTA_VENDA_INCONSISTENTE);
  }

  const relevancia =
    prep.clienteId && prep.clienteVivo
      ? await relevanciaCompra(ctx, prep.clienteId, v.finalizada_em ?? null)
      : null;
  await registrarAuditoriaPdv(ctx, {
    entidade: 'vendas',
    registroId: v.id,
    acao: 'criar',
    localizacao: 'PDV › Venda',
    descricao: `Venda ${v.numero_exibicao} finalizada no caixa ${caixa}: ${reais(v.total ?? '0.00')}`,
    usuarioId: v.operador_id,
    ocorridoEm: new Date(v.finalizada_em!),
    // As liberações do supervisor ligadas à venda (SYNC 9.7) ficam aqui; também sobem em `auditoria.registros`.
    depois: {
      numero: v.numero,
      total: v.total ?? null,
      custo_total: custo,
      itens: p.itens_venda.length,
      movimentos_estoque: doc.movimentos.length,
      compensacoes: compensacoes.length,
      ...(comodato.lancados ? { comodato: comodato.lancados } : {}),
      ...(valesDaVenda ? { vales: resumoValesDaVenda(valesDaVenda) } : {}),
      ...(trocasLigadas ? { trocas_imediatas: trocasLigadas } : {}),
      ...(acerto ? { trocas_acertadas: resumoAcerto(acerto) } : {}),
      estoque_id: prep.estoqueId,
      ...(prep.baixaInterna.situacao !== 'comum' ? { baixa_interna: prep.baixaInterna.situacao } : {}),
      liberacoes: p.liberacoes,
      ...resultadoRenumeracao(renumeracao),
    },
  });
  return {
    venda_id: minusculo(v.id),
    ...resultadoRenumeracao(renumeracao),
    custo_total: custo,
    movimentos: doc.movimentos.length,
    ...(compensacoes.length ? { compensacoes: compensacoes.length } : {}),
    ...(comodato.lancados ? { comodato: comodato.lancados } : {}),
    ...(valesDaVenda ? { vales: resumoValesDaVenda(valesDaVenda) } : {}),
    ...(trocasLigadas ? { trocas_imediatas: trocasLigadas } : {}),
    ...(acerto ? { trocas_acertadas: resumoAcerto(acerto) } : {}),
    ...(relevancia ? { relevancia_compra: relevancia } : {}),
    ...(alertasGerados.length ? { alertas: alertasGerados } : {}),
  };
}

/** O acerto das trocas que chegaram antes da venda (F3-B44), para o resultado e a auditoria. */
function resumoAcerto(a: AcertoTrocas) {
  return {
    trocas: a.trocas,
    itens: a.itens,
    devolucao: a.devolucao,
    ...(a.ignorados.length ? { ignorados: a.ignorados } : {}),
  };
}

/** O que a venda fez com os vales (F3-B42), para o resultado e a auditoria: só os números que não são zero. */
function resumoValesDaVenda(r: ValesDaVenda) {
  return {
    ...(r.utilizacoes ? { utilizacoes: r.utilizacoes } : {}),
    ...(r.pendentes ? { pendentes: r.pendentes } : {}),
    ...(r.reservasConsumidas ? { reservas_consumidas: r.reservasConsumidas } : {}),
    ...(r.transferidas ? { transferidas: r.transferidas } : {}),
  };
}

/**
 * Relevância `compra` do cliente na loja do terminal (MD 3.5.4; D19): linha nova toca a pessoa e as filhas para
 * descerem aos PDVs da loja; a que já existe só avança `ultima_ocorrencia_em` uma vez por dia (T15). Devolve o que fez.
 * A venda passa a `finalizada_em`; o cadastro rápido do caixa (F3-B37, `handlers/pessoas.ts`), o `criado_em` dele.
 *
 * A data vem do relógio do caixa e marca o prazo de retenção da LGPD, então nunca fica no futuro: `least` com o `now()`
 * (o caixa com a BIOS em 2028, SYNC 12.3, não segura o cliente no espelho até 2029; sem data, vale o `now()`). A linha
 * que já está no futuro, gravada antes deste teto, volta para a data da venda nova, mesmo que mais velha. O teto vale
 * só para o prazo: as datas do movimento seguem a do caixa (SYNC 12.4).
 */
export async function relevanciaCompra(
  { tx, terminal }: Pick<ContextoHandler, 'tx' | 'terminal'>,
  pessoaId: string,
  quando: string | null,
): Promise<'criada' | 'atualizada' | null> {
  const { rows } = await tx.execute<{ nova: boolean }>(sql`
    insert into pessoas_relevancia_loja (pessoa_id, loja_id, motivo, ultima_ocorrencia_em)
    values (${pessoaId}, ${terminal.lojaId}, 'compra', least(${quando}::timestamptz, now()))
    on conflict (pessoa_id, loja_id, motivo) where excluido_em is null
    do update set ultima_ocorrencia_em = excluded.ultima_ocorrencia_em
     where pessoas_relevancia_loja.ultima_ocorrencia_em
           < excluded.ultima_ocorrencia_em - ${INTERVALO_RELEVANCIA_COMPRA}::interval
        or pessoas_relevancia_loja.ultima_ocorrencia_em > now()
    returning (xmax = 0) as nova`);
  const r = rows[0];
  if (!r) return null;
  // Depois da linha de relevância: a pessoa e as filhas ganham versão maior que ela (o PDV aplica em ordem).
  if (r.nova) await tocarPessoas(tx, [pessoaId]);
  return r.nova ? 'criada' : 'atualizada';
}

const dependenciaPessoa = (id: string): DependenciaEvento => ({ agregado_tipo: 'pessoa', agregado_id: id });

/** SYNC 9.7, 8.5: a sessão e as pessoas que o caixa pode ter criado (cadastro rápido, 1D) ficam como dependência. */
function dependenciasDaVenda(p: PayloadVendaFinalizadaV2): DependenciaEvento[] {
  const v = p.vendas;
  const pessoas = new Set(pessoasDaVenda(p).map(minusculo));
  return [
    ...(v.sessao_caixa_id ? [{ agregado_tipo: 'sessao_caixa', agregado_id: v.sessao_caixa_id }] : []),
    ...[...pessoas].map(dependenciaPessoa),
  ];
}

export const HANDLERS_VENDA: CatalogoHandlers = {
  'venda.finalizada': {
    /**
     * v3 (F3-B39; SYNC 17.5): o comodato (`vasilhames[].emprestados > 0`), (F3-B42) o pagamento em vale que baixa o
     * vale e (F3-B51) a baixa interna, a onda da R4. O mesmo schema da v2 (só a semântica muda), **anunciada** desde o
     * F3-B53 (release R4, PDV 0.15.0): a lista fica `[1, 2, 3]`. A v2 **não sai** (D242): o caixa 0.14.0/0.14.1 só abre
     * as telas da R3 com a v2 na lista (`RecursoNuvem.OndaR3`) e, com `[1, 3]`, voltaria a gravar a v1 sem complemento,
     * gelada, F8, lote e suspensão. O caixa instalado (0.13.0, 0.14.0, 0.14.1) continua gravando a v1 ou a v2, que
     * chegam aqui pelo upcast (identidade) e, pela `versaoOrigem` (também no Reprocessar), continuam recusando o
     * empréstimo, sem baixar vale e sem `BAIXA_INTERNA`.
     */
    3: {
      schema: payloadVendaFinalizadaV3Schema,
      versoes: {
        1: { schema: payloadVendaFinalizadaSchema, upcast: (p: PayloadVendaFinalizada) => p },
        2: { schema: payloadVendaFinalizadaV2Schema, upcast: (p: PayloadVendaFinalizadaV2) => p },
      },
      async dependencias(_ctx, p: PayloadVendaFinalizadaV3) {
        return dependenciasDaVenda(p);
      },
      preparar: prepararVenda,
      aplicar: aplicarVenda,
    },
    /**
     * v2 (F3-B14; SYNC 17.5): a baixa e o custo do complemento, a regra do lote, o vendedor e a comissão (a onda da
     * R3). Anunciada em `versoes_schema` desde a release R3 (F3-B30, PDV 0.14.0; até lá, aceita e fora da lista): o
     * caixa 0.14.0 grava a v2 depois do primeiro handshake com esta API; o PDV instalado (0.13.0 e anteriores) continua
     * gravando a v1, que chega aqui pelo upcast (identidade: a v1 não tem a `componentes_estoque` do complemento, que
     * vira lista vazia) e, pela `versaoOrigem`, grava os complementos sem baixa, como antes. A v1 nunca sai da lista.
     */
    2: {
      schema: payloadVendaFinalizadaV2Schema,
      versoes: {
        1: { schema: payloadVendaFinalizadaSchema, upcast: (p: PayloadVendaFinalizada) => p },
      },
      async dependencias(_ctx, p: PayloadVendaFinalizadaV2) {
        return dependenciasDaVenda(p);
      },
      preparar: prepararVenda,
      aplicar: aplicarVenda,
    },
  },
};
