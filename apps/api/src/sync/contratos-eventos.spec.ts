import * as contrato from '@genesis/shared';
import { getTableColumns, type Table } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as caixa from '../database/empresa/schema/caixa.js';
import * as creditoCaixa from '../database/empresa/schema/credito-caixa.js';
import * as financeiro from '../database/empresa/schema/financeiro.js';
import * as orcamentos from '../database/empresa/schema/orcamentos.js';
import * as trocasVales from '../database/empresa/schema/trocas-vales.js';
import * as vendas from '../database/empresa/schema/vendas.js';

/**
 * Contrato dos payloads (`@genesis/shared`, `sync/eventos.ts`) × tabelas da 0012 (decisão técnica T17 da 1C): cada
 * linha do payload leva as colunas da tabela, menos as padrão e as de `COLUNAS_FORA_DO_PAYLOAD`, e cada `z.enum` ou
 * `z.literal` das linhas repete a lista do CHECK da coluna (`CHECKS`). Coluna nova na migração sem o campo no contrato
 * (ou o contrário), ou um valor a mais num lado só, quebra aqui, antes de virar `PAYLOAD_INVALIDO` ou 23514 no handler.
 */
const PADRAO = ['criado_em', 'atualizado_em', 'excluido_em', 'versao', 'criado_por_id', 'atualizado_por_id'];

/** Tira `optional`/`nullable`/`default` e o array até o objeto da linha. */
function linha(s: z.ZodType): z.ZodObject {
  let atual: z.ZodType = s;
  for (;;) {
    if (atual instanceof z.ZodObject) return atual;
    if (
      atual instanceof z.ZodOptional ||
      atual instanceof z.ZodNullable ||
      atual instanceof z.ZodDefault ||
      atual instanceof z.ZodPrefault
    ) {
      atual = atual.unwrap() as z.ZodType;
    } else if (atual instanceof z.ZodArray) {
      atual = atual.element as z.ZodType;
    } else {
      throw new Error(`sem objeto em ${atual.constructor.name}`);
    }
  }
}

const bloco = (payload: z.ZodType, chave: string) => linha(linha(payload).shape[chave] as z.ZodType);

const TABELAS: Array<[keyof typeof contrato.COLUNAS_FORA_DO_PAYLOAD | string, Table, z.ZodObject, string[]]> =
  [
    ['vendas', vendas.vendas, bloco(contrato.payloadVendaFinalizadaSchema, 'vendas'), []],
    [
      'itens_venda',
      vendas.itensVenda,
      bloco(contrato.payloadVendaFinalizadaSchema, 'itens_venda'),
      ['componentes_estoque'],
    ],
    [
      'itens_venda_complementos',
      vendas.itensVendaComplementos,
      bloco(contrato.payloadVendaFinalizadaSchema, 'itens_venda_complementos'),
      [],
    ],
    [
      'pagamentos_venda',
      vendas.pagamentosVenda,
      bloco(contrato.payloadVendaFinalizadaSchema, 'pagamentos_venda'),
      [],
    ],
    [
      'parcelas_venda',
      vendas.parcelasVenda,
      bloco(contrato.payloadVendaFinalizadaSchema, 'parcelas_venda'),
      [],
    ],
    [
      'transacoes_tef',
      vendas.transacoesTef,
      bloco(contrato.payloadVendaFinalizadaSchema, 'transacoes_tef'),
      [],
    ],
    ['cobrancas_pix', vendas.cobrancasPix, bloco(contrato.payloadVendaFinalizadaSchema, 'cobrancas_pix'), []],
    ['sessoes_caixa', caixa.sessoesCaixa, bloco(contrato.payloadCaixaAbertoSchema, 'sessoes_caixa'), []],
    [
      'movimentos_caixa',
      caixa.movimentosCaixa,
      bloco(contrato.payloadCaixaSangriaSchema, 'movimentos_caixa'),
      [],
    ],
    [
      'fechamentos_caixa',
      caixa.fechamentosCaixa,
      bloco(contrato.payloadCaixaFechadoSchema, 'fechamentos_caixa'),
      [],
    ],
    [
      'fechamentos_caixa_formas',
      caixa.fechamentosCaixaFormas,
      bloco(contrato.payloadCaixaFechadoSchema, 'fechamentos_caixa_formas'),
      [],
    ],
    [
      'movimentos_vasilhame',
      caixa.movimentosVasilhame,
      bloco(contrato.payloadVasilhameMovimentadoSchema, 'movimentos_vasilhame'),
      [],
    ],
    // F3-B41: as linhas do vale (as mesmas no `vale.*`, no `troca.registrada` e no vasilhame v2 com destino `vale`).
    ['vales', trocasVales.vales, contrato.linhaValeSchema, []],
    ['movimentos_vale', trocasVales.movimentosVale, contrato.linhaMovimentoValeSchema, []],
    // F3-B43: a troca e os itens dela (`troca.registrada`).
    ['trocas', trocasVales.trocas, bloco(contrato.payloadTrocaRegistradaSchema, 'trocas'), []],
    ['itens_troca', trocasVales.itensTroca, bloco(contrato.payloadTrocaRegistradaSchema, 'itens_troca'), []],
    // F3-B60: o orçamento salvo no caixa e os itens dele (`orcamento.criado_no_caixa`).
    [
      'orcamentos',
      orcamentos.orcamentos,
      bloco(contrato.payloadOrcamentoCriadoNoCaixaSchema, 'orcamentos'),
      [],
    ],
    [
      'itens_orcamento',
      orcamentos.itensOrcamento,
      bloco(contrato.payloadOrcamentoCriadoNoCaixaSchema, 'itens_orcamento'),
      [],
    ],
    // F4-B21: o recebimento de crediário no caixa e os pagamentos dele (`crediario.recebido`, SYNC 9.25).
    [
      'recebimentos_crediario',
      creditoCaixa.recebimentosCrediario,
      bloco(contrato.payloadCrediarioRecebidoSchema, 'recebimentos_crediario'),
      [],
    ],
    [
      'pagamentos_recebimento_crediario',
      creditoCaixa.pagamentosRecebimentoCrediario,
      bloco(contrato.payloadCrediarioRecebidoSchema, 'pagamentos_recebimento_crediario'),
      [],
    ],
  ];

/**
 * Lista do CHECK de cada coluna com enum no contrato (`tabela.coluna`), a mesma constante que o Drizzle usa no
 * `check(...)` da 0012. `tipo_forma` não tem CHECK nas tabelas da venda e do fechamento (é snapshot), mas vem de
 * `formas_pagamento.tipo_forma` (`ck_formas_pagamento_tipo_forma`).
 */
const CHECKS: Record<string, readonly string[]> = {
  'vendas.tipo': vendas.TIPOS_VENDA,
  'vendas.canal': vendas.CANAIS_VENDA,
  'vendas.modo': vendas.MODOS_VENDA,
  'vendas.status': vendas.STATUS_VENDA,
  'vendas.status_fiscal': vendas.STATUS_FISCAL_VENDA,
  'vendas.devolucao': vendas.DEVOLUCOES_VENDA,
  'vendas.tipo_preco': vendas.TIPOS_PRECO_VENDA,
  'vendas.desconto_total_origem': vendas.ORIGENS_DESCONTO_TOTAL_VENDA,
  'vendas.cancelamento_origem': vendas.ORIGENS_CANCELAMENTO_VENDA,
  'itens_venda.origem_preco': vendas.ORIGENS_PRECO_ITEM,
  'itens_venda.origem_entrada': vendas.ORIGENS_ENTRADA_ITEM,
  'pagamentos_venda.status': vendas.STATUS_PAGAMENTO_VENDA,
  'pagamentos_venda.tipo_forma': financeiro.TIPOS_FORMA_PAGAMENTO,
  'transacoes_tef.operacao': vendas.OPERACOES_TRANSACAO_TEF,
  'transacoes_tef.status': vendas.STATUS_TRANSACAO_TEF,
  'cobrancas_pix.tipo': vendas.TIPOS_COBRANCA_PIX,
  'cobrancas_pix.status': vendas.STATUS_COBRANCA_PIX,
  'sessoes_caixa.status': caixa.STATUS_SESSAO_CAIXA,
  'movimentos_caixa.tipo': caixa.TIPOS_MOVIMENTO_CAIXA,
  'fechamentos_caixa.tipo': caixa.TIPOS_FECHAMENTO_CAIXA,
  'fechamentos_caixa_formas.tipo_forma': financeiro.TIPOS_FORMA_PAGAMENTO,
  'movimentos_vasilhame.destino': caixa.DESTINOS_MOVIMENTO_VASILHAME,
  'vales.tipo': trocasVales.TIPOS_VALE,
  'vales.status': trocasVales.STATUS_VALE,
  'vales.origem_tipo': trocasVales.ORIGENS_VALE,
  'movimentos_vale.tipo': trocasVales.TIPOS_MOVIMENTO_VALE,
  'trocas.resolucao': trocasVales.RESOLUCOES_TROCA,
  'trocas.status': trocasVales.STATUS_TROCA,
  'itens_troca.destino': trocasVales.DESTINOS_ITEM_TROCA,
  'orcamentos.status': orcamentos.STATUS_ORCAMENTO,
  'orcamentos.desconto_tipo': orcamentos.TIPOS_DESCONTO_ORCAMENTO,
  'orcamentos.origem': orcamentos.ORIGENS_ORCAMENTO,
  'pagamentos_recebimento_crediario.status': vendas.STATUS_PAGAMENTO_VENDA,
  'pagamentos_recebimento_crediario.tipo_forma': creditoCaixa.TIPOS_FORMA_RECEBIMENTO_CREDIARIO,
};

/**
 * Linhas de cada payload em que o enum aparece, além das de `TABELAS`: a forma A do `venda.cancelada` e os movimentos e
 * a sessão dos outros eventos de caixa (cada um com o seu `z.literal`).
 */
const LINHAS_COM_ENUM: Array<[string, z.ZodObject]> = [
  ...TABELAS.map(([nome, , schema]) => [nome, schema] as [string, z.ZodObject]),
  ['vendas', bloco(contrato.payloadVendaCanceladaEmAndamentoSchema, 'vendas')],
  ['vendas', bloco(contrato.payloadVendaCanceladaFinalizadaSchema, 'vendas')],
  ['pagamentos_venda', bloco(contrato.payloadVendaCanceladaFinalizadaSchema, 'pagamentos_venda')],
  ['movimentos_caixa', bloco(contrato.payloadVendaCanceladaFinalizadaSchema, 'movimentos_caixa')],
  ['transacoes_tef', bloco(contrato.payloadVendaCanceladaFinalizadaSchema, 'transacoes_tef')],
  ['movimentos_caixa', bloco(contrato.payloadCaixaAbertoSchema, 'movimentos_caixa')],
  ['movimentos_caixa', bloco(contrato.payloadCaixaReforcoSchema, 'movimentos_caixa')],
  ['movimentos_caixa', bloco(contrato.payloadCaixaFechadoSchema, 'movimentos_caixa')],
  ['sessoes_caixa', bloco(contrato.payloadCaixaFechadoSchema, 'sessoes_caixa')],
  ['vales', bloco(contrato.payloadValeEmitidoSchema, 'vales')],
  ['movimentos_vale', bloco(contrato.payloadValeEmitidoSchema, 'movimentos_vale')],
  ['movimentos_vale', bloco(contrato.payloadValeUtilizadoSchema, 'movimentos_vale')],
  ['movimentos_caixa', bloco(contrato.payloadValeUtilizadoSchema, 'movimentos_caixa')],
  ['vales', bloco(contrato.payloadValeCanceladoSchema, 'vales')],
  ['movimentos_vale', bloco(contrato.payloadValeCanceladoSchema, 'movimentos_vale')],
  ['vales', bloco(contrato.payloadTrocaRegistradaSchema, 'vales')],
  ['movimentos_vale', bloco(contrato.payloadTrocaRegistradaSchema, 'movimentos_vale')],
  ['movimentos_caixa', bloco(contrato.payloadTrocaRegistradaSchema, 'movimentos_caixa')],
  [
    'pagamentos_recebimento_crediario',
    bloco(contrato.payloadCrediarioRecebimentoCanceladoSchema, 'pagamentos_recebimento_crediario'),
  ],
];

/** Enums só de payload (sem coluna, logo sem CHECK): ficam de fora da conferência. */
const ENUMS_SO_PAYLOAD = ['pagamentos_venda.estorno', 'pagamentos_recebimento_crediario.estorno'];

/** Valores de texto de um `z.enum` (todos) ou `z.literal` (subconjunto de propósito), sem `optional`/`nullable`. */
function valoresEnum(s: z.ZodType): { valores: string[]; literal: boolean } | null {
  let atual = s;
  while (atual instanceof z.ZodOptional || atual instanceof z.ZodNullable || atual instanceof z.ZodDefault) {
    atual = atual.unwrap() as z.ZodType;
  }
  if (atual instanceof z.ZodEnum) return { valores: atual.options.map(String), literal: false };
  if (atual instanceof z.ZodLiteral && [...atual.values].every((v) => typeof v === 'string')) {
    return { valores: [...atual.values] as string[], literal: true };
  }
  return null;
}

describe('contrato dos payloads × tabelas da nuvem', () => {
  it.each(TABELAS)(
    '%s: as chaves do contrato são as colunas que o PDV preenche',
    (nome, tabela, schema, soPayload) => {
      const fora = (
        contrato.COLUNAS_FORA_DO_PAYLOAD as Record<
          string,
          { nuvem: readonly string[]; erp: readonly string[] }
        >
      )[nome];
      const colunas = Object.values(getTableColumns(tabela))
        .map((c) => c.name)
        .filter((c) => !PADRAO.includes(c) && !fora?.nuvem.includes(c) && !fora?.erp.includes(c));
      const chaves = Object.keys(schema.shape).filter((c) => !soPayload.includes(c));
      expect(chaves.sort()).toEqual(colunas.sort());
    },
  );

  it.each(TABELAS)('%s: coluna not null sem padrão é obrigatória no contrato', (_nome, tabela, schema) => {
    const obrigatorias = Object.values(getTableColumns(tabela))
      .filter((c) => c.notNull && !c.hasDefault && !c.generated)
      .map((c) => c.name)
      .filter((c) => c in schema.shape);
    const opcionais = obrigatorias.filter((c) => (schema.shape[c] as z.ZodType).safeParse(undefined).success);
    expect(opcionais).toEqual([]);
  });

  it('cada enum das linhas do contrato é a lista do CHECK da coluna (z.literal: subconjunto dela)', () => {
    const divergentes: unknown[] = [];
    for (const [tabela, schema] of LINHAS_COM_ENUM) {
      for (const [coluna, campo] of Object.entries(schema.shape as Record<string, z.ZodType>)) {
        const e = valoresEnum(campo);
        if (!e || ENUMS_SO_PAYLOAD.includes(`${tabela}.${coluna}`)) continue;
        const check = CHECKS[`${tabela}.${coluna}`];
        const ok = check
          ? e.literal
            ? e.valores.every((v) => check.includes(v))
            : [...e.valores].sort().join() === [...check].sort().join()
          : false;
        if (!ok)
          divergentes.push({ coluna: `${tabela}.${coluna}`, contrato: e.valores, check: check ?? null });
      }
    }
    expect(divergentes).toEqual([]);
  });

  it('as listas exportadas pelo contrato são as dos CHECKs da 0012', () => {
    expect([...contrato.TIPOS_VENDA]).toEqual([...vendas.TIPOS_VENDA]);
    expect([...contrato.CANAIS_VENDA]).toEqual([...vendas.CANAIS_VENDA]);
    expect([...contrato.MODOS_VENDA]).toEqual([...vendas.MODOS_VENDA]);
    expect([...contrato.STATUS_FISCAL_VENDA]).toEqual([...vendas.STATUS_FISCAL_VENDA]);
    expect([...contrato.ORIGENS_PRECO_ITEM]).toEqual([...vendas.ORIGENS_PRECO_ITEM]);
    expect([...contrato.ORIGENS_ENTRADA_ITEM]).toEqual([...vendas.ORIGENS_ENTRADA_ITEM]);
    expect([...contrato.STATUS_PAGAMENTO_VENDA]).toEqual([...vendas.STATUS_PAGAMENTO_VENDA]);
    expect([...contrato.TIPOS_MOVIMENTO_CAIXA]).toEqual([...caixa.TIPOS_MOVIMENTO_CAIXA]);
    expect([...contrato.DESTINOS_MOVIMENTO_VASILHAME]).toEqual([...caixa.DESTINOS_MOVIMENTO_VASILHAME]);
    expect([...contrato.TIPOS_PRECO_VENDA]).toEqual([...vendas.TIPOS_PRECO_VENDA]);
    expect([...contrato.ORIGENS_CANCELAMENTO_VENDA]).toEqual([...vendas.ORIGENS_CANCELAMENTO_VENDA]);
    expect([...contrato.ORIGENS_DESCONTO_TOTAL_VENDA]).toEqual([...vendas.ORIGENS_DESCONTO_TOTAL_VENDA]);
    expect([...contrato.OPERACOES_TRANSACAO_TEF]).toEqual([...vendas.OPERACOES_TRANSACAO_TEF]);
    expect([...contrato.STATUS_TRANSACAO_TEF]).toEqual([...vendas.STATUS_TRANSACAO_TEF]);
    expect([...contrato.TIPOS_COBRANCA_PIX]).toEqual([...vendas.TIPOS_COBRANCA_PIX]);
    expect([...contrato.STATUS_COBRANCA_PIX]).toEqual([...vendas.STATUS_COBRANCA_PIX]);
    expect([...contrato.TIPOS_FECHAMENTO_CAIXA]).toEqual([...caixa.TIPOS_FECHAMENTO_CAIXA]);
    expect([...contrato.TIPOS_VALE]).toEqual([...trocasVales.TIPOS_VALE]);
    expect([...contrato.STATUS_VALE]).toEqual([...trocasVales.STATUS_VALE]);
    expect([...contrato.ORIGENS_VALE]).toEqual([...trocasVales.ORIGENS_VALE]);
    expect([...contrato.TIPOS_MOVIMENTO_VALE]).toEqual([...trocasVales.TIPOS_MOVIMENTO_VALE]);
    expect([...contrato.RESOLUCOES_TROCA]).toEqual([...trocasVales.RESOLUCOES_TROCA]);
    expect([...contrato.STATUS_TROCA]).toEqual([...trocasVales.STATUS_TROCA]);
    expect([...contrato.DESTINOS_ITEM_TROCA]).toEqual([...trocasVales.DESTINOS_ITEM_TROCA]);
    expect([...contrato.TIPOS_DESCONTO_ORCAMENTO]).toEqual([...orcamentos.TIPOS_DESCONTO_ORCAMENTO]);
    expect([...contrato.STATUS_ORCAMENTO]).toEqual([...orcamentos.STATUS_ORCAMENTO]);
    expect([...contrato.TIPOS_FORMA_RECEBIMENTO_CREDIARIO]).toEqual([
      ...creditoCaixa.TIPOS_FORMA_RECEBIMENTO_CREDIARIO,
    ]);
  });

  it('COLUNAS_FORA_DO_PAYLOAD só cita colunas que existem', () => {
    // As da Fase 3 (trocas, vales, orçamentos) ganharam contrato nos blocos dos eventos (F3-B41, F3-B43, F3-B60) e estão
    // em `TABELAS`. A tabela nova que entrar em `COLUNAS_FORA_DO_PAYLOAD` antes do contrato dela entra aqui, ao lado.
    const tabelas: Record<string, Table> = Object.fromEntries(
      TABELAS.map(([nome, tabela]) => [nome, tabela]),
    );
    const inexistentes: string[] = [];
    for (const [nome, fora] of Object.entries(
      contrato.COLUNAS_FORA_DO_PAYLOAD as Record<
        string,
        { nuvem: readonly string[]; erp: readonly string[] }
      >,
    )) {
      const tabela = tabelas[nome];
      if (!tabela) {
        inexistentes.push(nome);
        continue;
      }
      const colunas = new Set(Object.values(getTableColumns(tabela)).map((c) => c.name));
      for (const c of [...fora.nuvem, ...fora.erp])
        if (!colunas.has(c) || PADRAO.includes(c)) inexistentes.push(`${nome}.${c}`);
    }
    expect(inexistentes).toEqual([]);
  });

  it('handler de tipo contratado valida com o schema do contrato, não com um próprio', async () => {
    // O PDV gera o payload que a fixture fixa; um schema paralelo na API deixaria os dois divergirem calados. A nuvem
    // só anuncia em `versoes_schema` o tipo que tem handler (T13): na 1C eles entram no C5 (caixa), C6b e C7.
    // As versões anteriores que o handler converte (`versoes`, F3-B4) também usam o schema do contrato.
    const { HANDLERS } = await import('./eventos.js');
    for (const [tipo, c] of Object.entries(contrato.CONTRATOS_EVENTOS)) {
      const doContrato = c.versoes as Record<string, z.ZodType>;
      for (const [versao, handler] of Object.entries(HANDLERS[tipo] ?? {})) {
        const schemas: Array<[string, z.ZodType]> = [
          [versao, handler.schema],
          ...Object.entries(handler.versoes ?? {}).map(([n, v]): [string, z.ZodType] => [n, v.schema]),
        ];
        for (const [n, schema] of schemas) {
          expect({ tipo, versao: n, mesmo: schema === doContrato[n] }).toEqual({
            tipo,
            versao: n,
            mesmo: true,
          });
        }
      }
    }
  });
});

/**
 * Tipos com contrato e sem handler (nada anunciado). Vazio desde o F4-B25b: o `crediario.recebido` ganhou o handler no
 * F4-B25 e o `crediario.recebimento_cancelado` no F4-B25b. O próximo contrato antes do handler entra aqui.
 */
const CONTRATOS_SEM_HANDLER: readonly string[] = [];

/**
 * A onda do crediário no caixa (Fase 4, a R7): o handler já aceita, fora do `versoes_schema` (`anunciada: false`) até o
 * F4-B29, que anuncia os dois juntos com o caixa que os grava.
 */
const ACEITOS_SEM_ANUNCIO: readonly (readonly [string, number])[] = [
  ['crediario.recebido', 1],
  ['crediario.recebimento_cancelado', 1],
];

describe('versões por tipo e upcasters (SYNC 17.5; F3-B4)', () => {
  it('os contratos sem handler estão no catálogo do contrato, sem handler e sem anúncio', async () => {
    const { HANDLERS, versoesSchemaAceitas } = await import('./eventos.js');
    const anunciadas = versoesSchemaAceitas();
    for (const tipo of CONTRATOS_SEM_HANDLER) {
      expect({ tipo, contrato: tipo in contrato.CONTRATOS_EVENTOS }).toEqual({ tipo, contrato: true });
      expect({ tipo, handler: HANDLERS[tipo] }).toEqual({ tipo, handler: undefined });
      expect({ tipo, anunciada: anunciadas[tipo] }).toEqual({ tipo, anunciada: undefined });
    }
  });

  /**
   * Fixture `<tipo>[.vN][.variante].payload.json` → tipo e versão (sem `.vN`, a v1). O tipo é o maior prefixo que
   * está no catálogo de handlers (`venda.cancelada.finalizada` é o `venda.cancelada` na forma A).
   */
  function tipoDaFixture(nome: string, tipos: readonly string[]): { tipo: string; versao: number } | null {
    const base = nome.replace(/\.payload\.json$/, '');
    const tipo = [...tipos]
      .sort((a, b) => b.length - a.length)
      .find((t) => base === t || base.startsWith(`${t}.`));
    if (!tipo) return null;
    const versao = /^\.v(\d+)(?:\.|$)/.exec(base.slice(tipo.length));
    return { tipo, versao: versao ? Number(versao[1]) : 1 };
  }

  it('toda fixture vN passa pelo upcast até a versão atual do handler', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { HANDLERS } = await import('./eventos.js');
    const { converterPayload, resolverHandler } = await import('./handlers/comum.js');
    const pasta = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
    const fixtures = readdirSync(pasta).filter((f) => f.endsWith('.payload.json'));
    expect(fixtures.length).toBeGreaterThan(0);
    const resultados = fixtures.map((f) => {
      const alvo = tipoDaFixture(f, Object.keys(HANDLERS));
      // Contrato sem handler ainda (o `crediario.*` do F4-B21 ganha o handler no F4-B25): a fixture passa pelo schema
      // do contrato no `eventos.spec.ts` do shared, e aqui só não pode ter handler pela metade.
      const soContrato = tipoDaFixture(f, CONTRATOS_SEM_HANDLER);
      if (!alvo && soContrato && !HANDLERS[soContrato.tipo]) return { fixture: f, ok: true };
      if (!alvo) return { fixture: f, ok: false, motivo: 'tipo fora do catálogo' };
      const r = resolverHandler(HANDLERS, alvo.tipo, alvo.versao);
      if (!r) return { fixture: f, ok: false, motivo: `v${alvo.versao} sem handler` };
      const payload: unknown = JSON.parse(readFileSync(new URL(f, pasta), 'utf8'));
      const c = converterPayload(r, alvo.versao, payload);
      return c.success ? { fixture: f, ok: true } : { fixture: f, ok: false, motivo: c };
    });
    expect(resultados.filter((r) => !r.ok)).toEqual([]);
  });

  it('versoes_schema anuncia sempre a v1 de venda.finalizada e de vasilhame.movimentado (o PDV instalado grava a v1)', async () => {
    const { versoesSchemaAceitas } = await import('./eventos.js');
    const anunciadas = versoesSchemaAceitas();
    expect(anunciadas['venda.finalizada']).toContain(1);
    expect(anunciadas['vasilhame.movimentado']).toContain(1);
    // A onda da R3 (F3-B30, PDV 0.14.0) anunciou o `venda.finalizada` v2; a da R4 (F3-B53, PDV 0.15.0), a v3 e o
    // `vasilhame.movimentado` v2. A v2 da venda é **exigida** (D242): o caixa 0.14.0/0.14.1 só abre as telas da R3
    // (complementos, gelada, F8, lote, suspensão) com a v2 exata na lista (`RecursoNuvem.OndaR3`); com `[1, 3]`
    // voltaria a gravar a v1. Nenhuma outra versão nova.
    expect(anunciadas['venda.finalizada']).toEqual([1, 2, 3]);
    expect(anunciadas['vasilhame.movimentado']).toEqual([1, 2]);
    const comVersaoNova = Object.entries(anunciadas).filter(([, versoes]) => versoes.some((v) => v > 1));
    expect(comVersaoNova.sort(([a], [b]) => a.localeCompare(b))).toEqual([
      ['vasilhame.movimentado', [1, 2]],
      ['venda.finalizada', [1, 2, 3]],
    ]);
    // O formato do `GET /sync/estado` não muda: tipo → versões inteiras em ordem, e os da 1B continuam na v1.
    for (const [tipo, versoes] of Object.entries(anunciadas)) {
      expect({ tipo, versoes }).toEqual({ tipo, versoes: [...versoes].sort((a, b) => a - b) });
      expect(versoes.every((v) => Number.isInteger(v) && v >= 1)).toBe(true);
    }
    expect(anunciadas['auditoria.registros']).toEqual([1]);
    expect(anunciadas['terminal.configuracao_alterada']).toEqual([1]);
    // Os tipos novos da onda da R4, anunciados na v1 desde o F3-B53: o cadastro rápido do caixa (F3-B37), os vales
    // avulsos (F3-B41) e a troca (F3-B43). O caixa instalado antes da 0.15.0 nunca os grava.
    const { HANDLERS } = await import('./eventos.js');
    for (const tipo of [
      'pessoa.criada_no_caixa',
      'vale.emitido',
      'vale.utilizado',
      'vale.cancelado',
      'troca.registrada',
    ]) {
      expect(HANDLERS[tipo]?.[1]).toBeDefined();
      expect(anunciadas[tipo]).toEqual([1]);
    }
    // A onda da R5 (F3-B60), anunciada na v1 desde o F3-B65 (PDV 0.16.0): os dois `orcamento.*` **juntos** (o caixa
    // que importa um orçamento grava o `orcamento.convertido`; o que salva, o `orcamento.criado_no_caixa`). O caixa
    // instalado antes da 0.16.0 nunca os grava, e o recurso do F9 é o `orcamento.criado_no_caixa` v1.
    for (const tipo of ['orcamento.criado_no_caixa', 'orcamento.convertido']) {
      expect(HANDLERS[tipo]?.[1]).toBeDefined();
      expect(anunciadas[tipo]).toEqual([1]);
    }
    // Nenhuma versão aceita fica de fora do anúncio no fim da onda (a próxima onda volta a usar o `anunciada: false`
    // enquanto o caixa dela não sai): só a do crediário no caixa, no meio da onda dela (F4-B25 até o F4-B29).
    const aceitas = Object.entries(HANDLERS).flatMap(([tipo, porVersao]) =>
      Object.entries(porVersao).flatMap(([n, h]) => [
        [tipo, Number(n), h.anunciada],
        ...Object.entries(h.versoes ?? {}).map(([m, v]) => [tipo, Number(m), v.anunciada]),
      ]),
    );
    expect(aceitas.filter(([, , anunciada]) => anunciada === false).map(([t, n]) => [t, n])).toEqual(
      ACEITOS_SEM_ANUNCIO,
    );
    for (const [tipo] of ACEITOS_SEM_ANUNCIO) expect({ tipo, anunciada: anunciadas[tipo] }).toEqual({ tipo });
  });
});
