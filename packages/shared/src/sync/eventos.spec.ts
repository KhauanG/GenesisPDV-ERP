/// <reference types="node" />
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jcs } from '../jcs.js';
import { NUMERO_VENDA_MAXIMO } from './contratos.js';
import {
  ACOES_LIBERACAO_FASE3,
  ACOES_LIBERACAO_VENDA,
  CONTRATOS_EVENTOS,
  ESTORNOS_PAGAMENTO,
  ESTORNOS_RECEBIMENTO_CREDIARIO,
  formaVendaCancelada,
  MOTIVO_CANCELAMENTO_VENDA_MAX,
  MOTIVO_CANCELAMENTO_VENDA_MIN,
  MOVIMENTOS_CAIXA_CANCELAVEIS,
  payloadAlertaCadastroSchema,
  payloadCaixaAbertoSchema,
  payloadCaixaFechadoSchema,
  payloadCaixaMovimentoCanceladoSchema,
  payloadCaixaReforcoSchema,
  payloadCaixaSangriaSchema,
  payloadCrediarioRecebidoSchema,
  payloadCrediarioRecebimentoCanceladoSchema,
  payloadOrcamentoConvertidoSchema,
  payloadOrcamentoCriadoNoCaixaSchema,
  payloadPessoaCriadaNoCaixaSchema,
  payloadTrocaRegistradaSchema,
  payloadValeCanceladoSchema,
  payloadValeEmitidoSchema,
  payloadValeUtilizadoSchema,
  payloadVasilhameMovimentadoSchema,
  payloadVasilhameMovimentadoV2Schema,
  payloadVendaCanceladaEmAndamentoSchema,
  payloadVendaCanceladaFinalizadaSchema,
  payloadVendaCanceladaSchema,
  payloadVendaFinalizadaSchema,
  payloadVendaFinalizadaV2Schema,
  payloadVendaFinalizadaV3Schema,
  QUANTIDADE_MAXIMA_LINHA_PDV,
  type TipoEventoContratado,
  valeDoVasilhameSchema,
} from './eventos.js';
import { chavesDescartadas, lerFixtureSync, pastaFixturesSync as pasta } from './fixtures.teste.js';

/**
 * Suíte de contrato dos payloads (SYNC 9, 17.5): cada `*.payload.json` passa pelo zod aqui e, no PDV, pelo
 * `ContratosEventosTests` (as de venda são exatamente o que a `FabricaEventos` gera). A fixture traz **todas** as
 * chaves do contrato em cada linha: é o que pega a chave com nome errado, já que o schema aceita chave desconhecida.
 * `eventos.conferencias.json` guarda o que os dois lados conferem igual (bordas do motivo, ações de liberação e o
 * `payload_sha256` de cada fixture).
 */
const ler = (nome: string) => lerFixtureSync<Record<string, unknown>>(nome);

/** O payload da auditoria é da Fase 0 e passa só pela suíte do protocolo (`contratos.spec.ts`). */
const DA_FASE_0 = 'auditoria.registros.payload.json';

/** Fixture → tipo do evento e schema da forma (o `venda.cancelada` tem duas). */
const FIXTURES: Record<string, { tipo: TipoEventoContratado; schema: z.ZodType; versao?: number }> = {
  'caixa.aberto.payload.json': { tipo: 'caixa.aberto', schema: payloadCaixaAbertoSchema },
  'caixa.reforco.payload.json': { tipo: 'caixa.reforco', schema: payloadCaixaReforcoSchema },
  'caixa.sangria.payload.json': { tipo: 'caixa.sangria', schema: payloadCaixaSangriaSchema },
  'caixa.movimento_cancelado.payload.json': {
    tipo: 'caixa.movimento_cancelado',
    schema: payloadCaixaMovimentoCanceladoSchema,
  },
  'caixa.fechado.payload.json': { tipo: 'caixa.fechado', schema: payloadCaixaFechadoSchema },
  'caixa.fechado.troca_turno.payload.json': { tipo: 'caixa.fechado', schema: payloadCaixaFechadoSchema },
  'venda.finalizada.payload.json': { tipo: 'venda.finalizada', schema: payloadVendaFinalizadaSchema },
  // C11a: maquininha, PIX estático com a cobrança, CPF/cliente e a ficha técnica do produzido (gerada pelo PDV).
  'venda.finalizada.formas.payload.json': { tipo: 'venda.finalizada', schema: payloadVendaFinalizadaSchema },
  // C11c: cascos descontados na venda (desconto_total de origem cliente e devolvidos além dos devidos).
  'venda.finalizada.cascos.payload.json': { tipo: 'venda.finalizada', schema: payloadVendaFinalizadaSchema },
  // F3-B15: a venda com complementos do caixa novo, na v2 (a `componentes_estoque` na linha do complemento).
  'venda.finalizada.v2.complementos.payload.json': {
    tipo: 'venda.finalizada',
    schema: payloadVendaFinalizadaV2Schema,
    versao: 2,
  },
  // F3-B18: a lata gelada e a natural no preço parcelado (crédito em 3×), sem chave nova (v1).
  'venda.finalizada.gelada_parcelado.payload.json': {
    tipo: 'venda.finalizada',
    schema: payloadVendaFinalizadaSchema,
  },
  // F3-B20: o lote da lista, o vencido liberado (`lote_vencido`) e o digitado fora da lista, sem chave nova (v1).
  'venda.finalizada.lote.payload.json': {
    tipo: 'venda.finalizada',
    schema: payloadVendaFinalizadaSchema,
  },
  // F3-B21: a etiqueta por valor e por peso (o produto UN com KG no item) e o peso digitado liberado (`peso_manual`),
  // sem chave nova (v1).
  'venda.finalizada.balanca.payload.json': {
    tipo: 'venda.finalizada',
    schema: payloadVendaFinalizadaSchema,
  },
  'venda.cancelada.em_andamento.payload.json': {
    tipo: 'venda.cancelada',
    schema: payloadVendaCanceladaEmAndamentoSchema,
  },
  'venda.cancelada.finalizada.payload.json': {
    tipo: 'venda.cancelada',
    schema: payloadVendaCanceladaFinalizadaSchema,
  },
  'vasilhame.movimentado.payload.json': {
    tipo: 'vasilhame.movimentado',
    schema: payloadVasilhameMovimentadoSchema,
  },
  // F3-B49: o crédito dos cascos em vale (destino `vale`, só na v2), com o vale-compra e a emissão no mesmo payload.
  'vasilhame.movimentado.vale.payload.json': {
    tipo: 'vasilhame.movimentado',
    schema: payloadVasilhameMovimentadoV2Schema,
    versao: 2,
  },
  'alerta.cadastro.payload.json': { tipo: 'alerta.cadastro', schema: payloadAlertaCadastroSchema },
  // F3-B37: o cadastro rápido de cliente (SYNC 9.18), com o CPF de teste; a fábrica do PDV chega no F3-B38.
  'pessoa.criada_no_caixa.payload.json': {
    tipo: 'pessoa.criada_no_caixa',
    schema: payloadPessoaCriadaNoCaixaSchema,
  },
  // F3-B41: os vales avulsos (SYNC 9.17); a fábrica do PDV chega no F3-B48.
  'vale.emitido.payload.json': { tipo: 'vale.emitido', schema: payloadValeEmitidoSchema },
  'vale.utilizado.payload.json': { tipo: 'vale.utilizado', schema: payloadValeUtilizadoSchema },
  'vale.cancelado.payload.json': { tipo: 'vale.cancelado', schema: payloadValeCanceladoSchema },
  // F3-B43: a troca nas 3 resoluções (SYNC 9.16); a fábrica do PDV chega no F3-B47.
  'troca.registrada.payload.json': { tipo: 'troca.registrada', schema: payloadTrocaRegistradaSchema },
  'troca.registrada.dinheiro.payload.json': {
    tipo: 'troca.registrada',
    schema: payloadTrocaRegistradaSchema,
  },
  'troca.registrada.troca_imediata.payload.json': {
    tipo: 'troca.registrada',
    schema: payloadTrocaRegistradaSchema,
  },
  // F3-B60: o orçamento criado no caixa e a conversão (SYNC 9.19); a fábrica do PDV chega no F3-B63.
  'orcamento.criado_no_caixa.payload.json': {
    tipo: 'orcamento.criado_no_caixa',
    schema: payloadOrcamentoCriadoNoCaixaSchema,
  },
  'orcamento.convertido.payload.json': {
    tipo: 'orcamento.convertido',
    schema: payloadOrcamentoConvertidoSchema,
  },
  // F4-B21: o recebimento de crediário no caixa e o cancelamento (SYNC 9.25); a fábrica do PDV chega no F4-B28.
  'crediario.recebido.payload.json': {
    tipo: 'crediario.recebido',
    schema: payloadCrediarioRecebidoSchema,
  },
  'crediario.recebimento_cancelado.payload.json': {
    tipo: 'crediario.recebimento_cancelado',
    schema: payloadCrediarioRecebimentoCanceladoSchema,
  },
};
const DE_EVENTO = Object.entries(FIXTURES);

const CONFERENCIAS = lerFixtureSync<{
  motivo_cancelamento_venda: { minimo: number; maximo: number; aceitos: string[]; recusados: string[] };
  acoes_liberacao_venda: string[];
  movimentos_caixa_cancelaveis: string[];
  payload_sha256: Record<string, string>;
}>('eventos.conferencias.json');

/** Tira `optional`/`nullable`/`default` até o schema de dentro. */
function desembrulhar(s: z.ZodType): z.ZodType {
  let atual = s;
  while (
    atual instanceof z.ZodOptional ||
    atual instanceof z.ZodNullable ||
    atual instanceof z.ZodDefault ||
    atual instanceof z.ZodPrefault
  ) {
    atual = atual.unwrap() as z.ZodType;
  }
  return atual;
}

/** Chaves do contrato ausentes na fixture, em qualquer nível (objeto do zod contra o objeto do JSON). */
function chavesAusentes(schema: z.ZodType, valor: unknown, caminho = ''): string[] {
  const s = desembrulhar(schema);
  if (s instanceof z.ZodArray && Array.isArray(valor)) {
    return valor.flatMap((v, i) => chavesAusentes(s.element as z.ZodType, v, `${caminho}[${i}]`));
  }
  if (!(s instanceof z.ZodObject) || !valor || typeof valor !== 'object') return [];
  return Object.entries(s.shape as Record<string, z.ZodType>).flatMap(([chave, sub]) => {
    const p = caminho ? `${caminho}.${chave}` : chave;
    return chave in valor ? chavesAusentes(sub, (valor as Record<string, unknown>)[chave], p) : [p];
  });
}

const problemas = (schema: z.ZodType, v: unknown) =>
  (schema.safeParse(v).error?.issues ?? []).map((i) => `${i.path.join('.')}: ${i.message}`);

/**
 * Cópia profunda com a alteração aplicada (as fixtures não mudam entre os testes). O `any` é só para o teste mexer em
 * qualquer nível do JSON sem um tipo por fixture; o resultado volta como `unknown` para o schema.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function com(nome: string, mudar: (p: Record<string, any>) => void): Record<string, unknown> {
  const p = structuredClone(ler(nome));
  mudar(p);
  return p;
}

describe('payloads dos eventos (fixtures *.payload.json)', () => {
  it('toda fixture de payload da pasta tem schema aqui', () => {
    const arquivos = readdirSync(pasta).filter((f) => f.endsWith('.payload.json') && f !== DA_FASE_0);
    expect(arquivos.sort()).toEqual(Object.keys(FIXTURES).sort());
  });

  it('o payload_sha256 de cada fixture é o mesmo que o PDV calcula (JCS, SYNC 7.3)', () => {
    // O ContratosEventosTests confere os mesmos hashes com o Jcs do C#: uma diferença de serialização entre as duas
    // linguagens (número, escape, ordem de chave) quebra um dos lados.
    const arquivos = readdirSync(pasta).filter((f) => f.endsWith('.payload.json'));
    const calculados = Object.fromEntries(
      arquivos.map((f) => [
        f,
        createHash('sha256')
          .update(jcs(ler(f)), 'utf8')
          .digest('hex'),
      ]),
    );
    expect(calculados).toEqual(CONFERENCIAS.payload_sha256);
  });

  it.each(Object.entries(FIXTURES))('%s passa pelo schema sem descartar chave', (nome, { schema }) => {
    const fixture = ler(nome);
    expect(problemas(schema, fixture)).toEqual([]);
    expect(chavesDescartadas(fixture, schema.parse(fixture))).toEqual([]);
  });

  it.each(DE_EVENTO)('%s traz todas as chaves do contrato em cada linha', (nome, { schema }) => {
    expect(chavesAusentes(schema, ler(nome))).toEqual([]);
  });

  it.each(DE_EVENTO)(
    '%s passa pelo catálogo do tipo e dá o agregado do envelope',
    (nome, { tipo, versao }) => {
      const contrato = CONTRATOS_EVENTOS[tipo as TipoEventoContratado];
      const versoes = contrato.versoes as Record<number, z.ZodType>;
      const p = versoes[versao ?? 1]!.parse(ler(nome));
      const id = (contrato.agregadoId as (p: unknown) => string)(p);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    },
  );

  it('venda.cancelada: a forma vem da chave e cada forma é validada só pelo seu schema', () => {
    const b = ler('venda.cancelada.em_andamento.payload.json');
    const a = ler('venda.cancelada.finalizada.payload.json');
    expect([formaVendaCancelada(b), formaVendaCancelada(a)]).toEqual(['em_andamento', 'finalizada']);
    expect(payloadVendaCanceladaSchema.parse(b)).toHaveProperty('itens_venda');
    expect(payloadVendaCanceladaSchema.parse(a)).toHaveProperty('sessao_caixa_cancelamento_id');
    // A B com erro aponta o erro dela, sem o "falta sessao_caixa_cancelamento_id" da A.
    const bRuim = com('venda.cancelada.em_andamento.payload.json', (p) => {
      p.vendas.motivo_cancelamento = 'curto';
    });
    expect(problemas(payloadVendaCanceladaSchema, bRuim)).toEqual([
      'vendas.motivo_cancelamento: motivo de 15 a 255 caracteres',
    ]);
  });

  it('motivo do cancelamento da venda: de 15 a 255 caracteres sem as pontas, nas duas formas e igual ao PDV (O6)', () => {
    const regra = CONFERENCIAS.motivo_cancelamento_venda;
    expect([regra.minimo, regra.maximo]).toEqual([
      MOTIVO_CANCELAMENTO_VENDA_MIN,
      MOTIVO_CANCELAMENTO_VENDA_MAX,
    ]);
    const casos = [
      ...regra.aceitos.map((motivo) => [motivo, true] as const),
      ...regra.recusados.map((motivo) => [motivo, false] as const),
    ];
    for (const nome of [
      'venda.cancelada.em_andamento.payload.json',
      'venda.cancelada.finalizada.payload.json',
    ]) {
      for (const [motivo, ok] of casos) {
        const r = payloadVendaCanceladaSchema.safeParse(
          com(nome, (v) => {
            v.vendas.motivo_cancelamento = motivo;
          }),
        );
        expect({ nome, motivo, ok: r.success }).toEqual({ nome, motivo, ok });
        // As duas formas gravam o motivo aparado (o PDV também manda aparado, `Venda.Cancelar`).
        if (r.success) expect(r.data.vendas.motivo_cancelamento).toBe(motivo.trim());
      }
    }
  });

  it('ações de liberação: as que o PDV gera (AcaoLiberacao) são as da conferência', () => {
    expect([...ACOES_LIBERACAO_VENDA]).toEqual(CONFERENCIAS.acoes_liberacao_venda);
  });

  it('ações de liberação da Fase 3 (F3-B3): só constantes, sem repetir as que o PDV já gera, aceitas pelo contrato da venda', () => {
    expect(new Set(ACOES_LIBERACAO_FASE3).size).toBe(ACOES_LIBERACAO_FASE3.length);
    expect(
      ACOES_LIBERACAO_FASE3.filter((a) => (ACOES_LIBERACAO_VENDA as readonly string[]).includes(a)),
    ).toEqual([]);
    // O campo é texto livre (o PDV instalado não recusa a venda de um mais novo): toda ação nova passa no contrato de
    // verdade da venda, na liberação da fixture com a ação trocada (a de item e a da venda inteira).
    const comAcao = (acao: string, item: boolean) =>
      com('venda.finalizada.payload.json', (v) => {
        v.liberacoes[0].acao = acao;
        if (!item) v.liberacoes[0].item_venda_id = null;
      });
    for (const a of ACOES_LIBERACAO_FASE3)
      for (const item of [true, false])
        expect(problemas(payloadVendaFinalizadaSchema, comAcao(a, item)), `${a} (item: ${item})`).toEqual([]);
    // Controle: o mesmo caminho recusa uma ação fora do formato (o teste depende do schema, não de uma cópia da regra).
    expect(payloadVendaFinalizadaSchema.safeParse(comAcao('Ação inválida', true)).success).toBe(false);
  });

  it('movimentos canceláveis pelo caixa: os que o PDV deixa cancelar (TipoMovimentoCaixa.Cancelaveis) são os da conferência', () => {
    expect([...MOVIMENTOS_CAIXA_CANCELAVEIS]).toEqual(CONFERENCIAS.movimentos_caixa_cancelaveis);
  });

  it('venda: decimais na escala da coluna, linhas da própria venda e liberação de item da venda', () => {
    const nome = 'venda.finalizada.payload.json';
    const s = payloadVendaFinalizadaSchema;
    expect(
      problemas(
        s,
        com(nome, (p) => (p.vendas.total = '181.3')),
      ),
    ).toEqual(['vendas.total: decimal com 2 casas, sem sinal']);
    expect(
      problemas(
        s,
        com(nome, (p) => (p.itens_venda[0].quantidade = '0.000')),
      ),
    ).toEqual(['itens_venda.0.quantidade: deve ser maior que zero']);
    expect(
      problemas(
        s,
        com(nome, (p) => (p.itens_venda[1].venda_id = p.itens_venda[1].id)),
      ),
    ).toEqual(['itens_venda.1.venda_id: outra venda']);
    expect(
      problemas(
        s,
        com(nome, (p) => (p.liberacoes[0].item_venda_id = p.vendas.id)),
      ),
    ).toEqual(['liberacoes.0.item_venda_id: item fora da venda']);
    expect(
      problemas(
        s,
        com(nome, (p) => (p.itens_venda[2].kit_componente_id = null)),
      ),
    ).toEqual(['itens_venda.2.kit_grupo_id: colunas do combo incompletas']);
    expect(
      problemas(
        s,
        com(nome, (p) => (p.vasilhames[0].emprestados = 2)),
      ),
    ).toEqual(['vasilhames.0.pessoa_id: comodato exige o cliente']);
  });

  it('venda: chave nova e ação de liberação nova não recusam a venda (PDV mais novo não trava o outbox)', () => {
    const p = com('venda.finalizada.payload.json', (v) => {
      v.vendas.coluna_futura = 1;
      v.liberacoes[0].acao = 'preco_manual';
    });
    expect(payloadVendaFinalizadaSchema.safeParse(p).success).toBe(true);
    // Fechamento das contas não rejeita (P6): é o handler que grava e alerta VENDA_INCONSISTENTE.
    const somaErrada = com('venda.finalizada.payload.json', (v) => (v.vendas.total = '999.99'));
    expect(payloadVendaFinalizadaSchema.safeParse(somaErrada).success).toBe(true);
  });

  it('venda.cancelada A: estorno_venda por forma, só com estorno efetivado e sempre com a forma (O22)', () => {
    const nome = 'venda.cancelada.finalizada.payload.json';
    const s = payloadVendaCanceladaFinalizadaSchema;
    // A fixture tem o pagamento em dinheiro devolvido e os dois caminhos da O22: o estorno na maquininha (linha na
    // forma do cartão, que não sai da gaveta e cancela a conta a receber) e o PIX devolvido em dinheiro (somado na
    // linha da forma Dinheiro: sai da gaveta, mas a transação PIX e a conta a receber dela ficam).
    expect(ler(nome).pagamentos_venda).toEqual([
      expect.objectContaining({ estorno: 'dinheiro_devolvido' }),
      expect.objectContaining({ estorno: 'pos_cancelado_na_maquininha' }),
      expect.objectContaining({ estorno: 'devolvido_em_dinheiro' }),
    ]);
    // Só a devolução em dinheiro de um cartão já basta para exigir o estorno_venda (na forma Dinheiro).
    const soCartaoEmDinheiro = com(nome, (p) => {
      p.pagamentos_venda = [{ ...p.pagamentos_venda[1], estorno: 'devolvido_em_dinheiro' }];
      p.movimentos_caixa = [p.movimentos_caixa[0]];
    });
    expect(problemas(s, soCartaoEmDinheiro)).toEqual([]);
    expect(
      problemas(
        s,
        com(nome, (p) => {
          p.pagamentos_venda = [{ ...p.pagamentos_venda[1], estorno: 'devolvido_em_dinheiro' }];
          p.movimentos_caixa = [];
        }),
      ),
    ).toEqual(['movimentos_caixa: estorno_venda só (e sempre) com estorno efetivado']);
    const pendentes = com(nome, (p) => {
      p.pagamentos_venda[0].estorno = 'dinheiro_nao_devolvido';
      p.pagamentos_venda[1].estorno = 'tef_estorno_pendente';
      p.pagamentos_venda[2].estorno = 'pix_devolucao_pendente';
    });
    expect(problemas(s, pendentes)).toEqual([
      'movimentos_caixa: estorno_venda só (e sempre) com estorno efetivado',
    ]);
    const semMovimento = com(nome, (p) => (p.movimentos_caixa = []));
    expect(problemas(s, semMovimento)).toEqual([
      'movimentos_caixa: estorno_venda só (e sempre) com estorno efetivado',
    ]);
    const semForma = com(nome, (p) => (p.movimentos_caixa[0].forma_pagamento_id = null));
    expect(problemas(s, semForma)).toEqual(['movimentos_caixa.0.forma_pagamento_id: estorno sem a forma']);
    expect(
      problemas(
        s,
        com(nome, (p) => (p.pagamentos_venda[0].estorno = 'devolveu_no_balcao')),
      ),
    ).toHaveLength(1);
  });

  it('caixa: CHECKs da 0012 viram PAYLOAD_INVALIDO antes do banco', () => {
    const semQuemRetira = com('caixa.sangria.payload.json', (p) => {
      p.movimentos_caixa.quem_retira_usuario_id = null;
      p.movimentos_caixa.quem_retira_nome = null;
    });
    expect(problemas(payloadCaixaSangriaSchema, semQuemRetira)).toEqual([
      'movimentos_caixa.quem_retira_nome: quem retira',
    ]);
    // O reforço não exige quem entregou.
    const reforco = com('caixa.reforco.payload.json', (p) => {
      p.movimentos_caixa.quem_retira_usuario_id = null;
      p.movimentos_caixa.quem_retira_nome = null;
    });
    expect(payloadCaixaReforcoSchema.safeParse(reforco).success).toBe(true);
    const trocaQueZera = com(
      'caixa.fechado.troca_turno.payload.json',
      (p) => (p.fechamentos_caixa.zera_caixa = true),
    );
    expect(problemas(payloadCaixaFechadoSchema, trocaQueZera)).toEqual([
      'fechamentos_caixa.zera_caixa: zera só no fechamento',
    ]);
    const formaRepetida = com('caixa.fechado.payload.json', (p) => {
      p.fechamentos_caixa_formas[1].forma_pagamento_id = p.fechamentos_caixa_formas[0].forma_pagamento_id;
    });
    expect(problemas(payloadCaixaFechadoSchema, formaRepetida)).toEqual([
      'fechamentos_caixa_formas.1.forma_pagamento_id: forma repetida',
    ]);
    const aberturaDiferente = com(
      'caixa.aberto.payload.json',
      (p) => (p.movimentos_caixa[0].valor = '100.00'),
    );
    expect(problemas(payloadCaixaAbertoSchema, aberturaDiferente)).toEqual([
      'movimentos_caixa.0.valor: o movimento de abertura é o fundo de troco',
    ]);
    // Fundo zero: sessão sem movimento (ck_movimentos_caixa_valor exige valor > 0).
    const fundoZero = com('caixa.aberto.payload.json', (p) => {
      p.sessoes_caixa.fundo_troco = '0.00';
      p.movimentos_caixa = [];
    });
    expect(payloadCaixaAbertoSchema.safeParse(fundoZero).success).toBe(true);
    // Diferença do recebimento na troca de turno pode ser negativa; o fundo contado, não.
    const diferenca = com(
      'caixa.aberto.payload.json',
      (p) => (p.sessoes_caixa.diferenca_recebimento = '-5.00'),
    );
    expect(payloadCaixaAbertoSchema.safeParse(diferenca).success).toBe(true);
    const fundoNegativo = com('caixa.aberto.payload.json', (p) => (p.sessoes_caixa.fundo_troco = '-1.00'));
    expect(payloadCaixaAbertoSchema.safeParse(fundoNegativo).success).toBe(false);
  });

  it('vasilhame e alerta: destino e tipo fechados na v1', () => {
    const vale = com('vasilhame.movimentado.payload.json', (p) => (p.movimentos_vasilhame.destino = 'vale'));
    expect(problemas(payloadVasilhameMovimentadoSchema, vale)).toEqual([
      'movimentos_vasilhame.vale_id: vale só no destino vale',
    ]);
    const comodato = com(
      'vasilhame.movimentado.payload.json',
      (p) => (p.movimentos_vasilhame.destino = 'baixa_comodato'),
    );
    expect(problemas(payloadVasilhameMovimentadoSchema, comodato)).toEqual([
      'movimentos_vasilhame.pessoa_id: comodato exige o cliente',
    ]);
    const tipo = com('alerta.cadastro.payload.json', (p) => (p.tipo_alerta = 'preco_zerado'));
    expect(payloadAlertaCadastroSchema.safeParse(tipo).success).toBe(false);
  });

  it('quantidades de estoque do PDV com teto acima do que o caixa produz (README da API › decisão 210)', () => {
    const item = (q: string) =>
      problemas(
        payloadVendaFinalizadaSchema,
        com('venda.finalizada.payload.json', (p) => (p.itens_venda[0].quantidade = q)),
      );
    // O maior item do caixa (9.999,999) e o maior casco cobrado (9.999,999 cheios × 999 cascos) passam.
    expect(item('9999.999')).toEqual([]);
    expect(item(String(Math.ceil(9999.999 * 999)) + '.000')).toEqual([]);
    expect(item(QUANTIDADE_MAXIMA_LINHA_PDV)).toEqual([]);
    expect(item('10000000.000')).toEqual(['itens_venda.0.quantidade: decimal com 3 casas, sem sinal']);
    expect(item('999999999999.999')).toHaveLength(1);
    const componente = (q: string) =>
      problemas(
        payloadVendaFinalizadaSchema,
        com('venda.finalizada.formas.payload.json', (p) => {
          const comFicha = p.itens_venda.find(
            (i: { componentes_estoque: unknown[] }) => i.componentes_estoque.length,
          );
          comFicha.componentes_estoque[0].quantidade = q;
        }),
      );
    // A baixa de insumo não tem teto menor que a coluna: o PDV a calcula sem limite (item 9.999,999 × a ficha, que o
    // cadastro aceita até 999.999.999.999, × 2 na perda de 100%). Ficha de 50.000 ml × 2.500 unidades = 125.000.000
    // passa no contrato (quem segura é o LIMITE_ESTOQUE do motor); só o que não cabe na coluna é recusado.
    expect(componente(String(50_000 * 2_500) + '.000')).toEqual([]);
    expect(componente('999999999999.999')).toEqual([]);
    expect(componente('1000000000000.000')).toHaveLength(1);
    const casco = (q: string) =>
      problemas(
        payloadVasilhameMovimentadoSchema,
        com('vasilhame.movimentado.payload.json', (p) => (p.movimentos_vasilhame.quantidade = q)),
      );
    expect(casco('9999.000')).toEqual([]);
    expect(casco('10000000.000')).toEqual([
      'movimentos_vasilhame.quantidade: decimal com 3 casas, sem sinal',
    ]);
  });

  it('número da venda: até o que cabe no número exibido, nas vendas finalizada e cancelada (README da API › decisão 212)', () => {
    const numero = (n: number, fixture: string, schema: z.ZodType) =>
      problemas(
        schema,
        com(fixture, (p) => {
          p.vendas.numero = n;
          p.vendas.numero_exibicao = 'L01-C01-X';
        }),
      );
    for (const [fixture, schema] of [
      ['venda.finalizada.payload.json', payloadVendaFinalizadaSchema],
      ['venda.cancelada.em_andamento.payload.json', payloadVendaCanceladaSchema],
    ] as const) {
      expect(numero(NUMERO_VENDA_MAXIMO, fixture, schema)).toEqual([]);
      expect(numero(NUMERO_VENDA_MAXIMO + 1, fixture, schema)).toHaveLength(1);
    }
  });
});

describe('venda.finalizada v2 (F3-B14; SYNC 17.5)', () => {
  const ITEM = (ler('venda.finalizada.payload.json').itens_venda as Array<{ id: string }>)[0]!.id;
  interface Componente {
    produto_id: string;
    variacao_id: null;
    quantidade: string;
    origem: string;
  }
  /** Dois molhos da porção (o 1º item da fixture do C4): um vinculado Produzido, com a ficha, e um livre. */
  const molhos = () => {
    const molho = (id: string, descricao: string, componentes: Componente[]) => ({
      id,
      item_venda_id: ITEM,
      complemento_id: '01a1875f-0000-7000-8000-0000000000c1',
      grupo_nome: 'Molhos',
      descricao,
      quantidade: '2.000',
      preco_adicional: '1.5000',
      componentes_estoque: componentes as Componente[] | undefined,
    });
    return [
      molho('01a1875f-0000-7000-8000-0000000000a1', 'Molho da casa', [
        {
          produto_id: '01a1875f-0000-7000-8000-0000000000b1',
          variacao_id: null,
          quantidade: '0.060',
          origem: 'ficha_tecnica',
        },
      ]),
      molho('01a1875f-0000-7000-8000-0000000000a2', 'Barbecue', []),
    ];
  };
  const comComplementos = (linhas: unknown[]) =>
    com('venda.finalizada.payload.json', (p) => (p.itens_venda_complementos = linhas));

  it('o contrato do tipo tem a v1, a v2 e a v3 (F3-B39); a fixture de cada venda da v1 passa igual na v2', () => {
    expect(CONTRATOS_EVENTOS['venda.finalizada'].versoes).toEqual({
      1: payloadVendaFinalizadaSchema,
      2: payloadVendaFinalizadaV2Schema,
      3: payloadVendaFinalizadaV3Schema,
    });
    for (const nome of [
      'venda.finalizada.payload.json',
      'venda.finalizada.formas.payload.json',
      'venda.finalizada.cascos.payload.json',
    ]) {
      expect(payloadVendaFinalizadaV2Schema.parse(ler(nome))).toEqual(
        payloadVendaFinalizadaSchema.parse(ler(nome)),
      );
    }
  });

  it('a linha do complemento leva a componentes_estoque na v2 (vazia quando falta); a v1 descarta a chave', () => {
    const p = comComplementos(molhos());
    expect(problemas(payloadVendaFinalizadaV2Schema, p)).toEqual([]);
    expect(chavesDescartadas(p, payloadVendaFinalizadaV2Schema.parse(p))).toEqual([]);
    expect(chavesDescartadas(p, payloadVendaFinalizadaSchema.parse(p))).toEqual([
      'itens_venda_complementos[0].componentes_estoque',
      'itens_venda_complementos[1].componentes_estoque',
    ]);
    const semLista = comComplementos([{ ...molhos()[1], componentes_estoque: undefined }]);
    expect(
      payloadVendaFinalizadaV2Schema.parse(semLista).itens_venda_complementos[0]!.componentes_estoque,
    ).toEqual([]);
    // As regras da baixa da ficha valem na lista do complemento: quantidade maior que zero e a origem conhecida.
    const [ruim] = molhos();
    ruim!.componentes_estoque![0] = {
      ...ruim!.componentes_estoque![0]!,
      quantidade: '0.000',
      origem: 'outra',
    };
    expect(problemas(payloadVendaFinalizadaV2Schema, comComplementos([ruim]))).toHaveLength(2);
    // A coerência do documento é a mesma da v1: o complemento de um item fora da venda é recusado.
    const fora = comComplementos([{ ...molhos()[1], item_venda_id: '01a1875f-0000-7000-8000-0000000000ff' }]);
    expect(problemas(payloadVendaFinalizadaV2Schema, fora)).toEqual([
      'itens_venda_complementos.0.item_venda_id: item fora da venda',
    ]);
  });
});

describe('comodato: venda.finalizada v3 e vasilhame.movimentado v2 (F3-B39; SYNC 17.5)', () => {
  it('a v3 da venda é o mesmo contrato da v2 (só a semântica do emprestados muda)', () => {
    expect(payloadVendaFinalizadaV3Schema).toBe(payloadVendaFinalizadaV2Schema);
    const p = com('venda.finalizada.cascos.payload.json', (v) => {
      v.vasilhames[0].emprestados = 2;
    });
    // O contrato (desde a v1) já exige a pessoa do comodato; a v1 e a v2 com emprestados são recusadas pela nuvem.
    expect(problemas(payloadVendaFinalizadaV3Schema, p)).toEqual([
      'vasilhames.0.pessoa_id: comodato exige o cliente',
    ]);
    p.vasilhames = [{ ...(p.vasilhames as object[])[0], pessoa_id: '01a1875f-0000-7000-8000-0000000000d1' }];
    expect(problemas(payloadVendaFinalizadaV3Schema, p)).toEqual([]);
  });

  it('o contrato do vasilhame tem a v1 e a v2; a fixture da v1 passa igual na v2', () => {
    expect(CONTRATOS_EVENTOS['vasilhame.movimentado'].versoes).toEqual({
      1: payloadVasilhameMovimentadoSchema,
      2: payloadVasilhameMovimentadoV2Schema,
    });
    const nome = 'vasilhame.movimentado.payload.json';
    expect(payloadVasilhameMovimentadoV2Schema.parse(ler(nome))).toEqual(
      payloadVasilhameMovimentadoSchema.parse(ler(nome)),
    );
  });

  it('a v2 nasce com os três destinos e confere o vale só no destino vale', () => {
    const baixa = com('vasilhame.movimentado.payload.json', (p) => {
      p.movimentos_vasilhame.destino = 'baixa_comodato';
      p.movimentos_vasilhame.pessoa_id = '01a1875f-0000-7000-8000-0000000000d1';
    });
    expect(problemas(payloadVasilhameMovimentadoV2Schema, baixa)).toEqual([]);
    // Vale fora do destino vale e o destino vale sem o vale (o conteúdo das linhas é do F3-B49).
    const valeNaEntrada = com('vasilhame.movimentado.payload.json', (p) => {
      p.vales = [{ id: '01a1875f-0000-7000-8000-0000000000e1' }];
    });
    expect(problemas(payloadVasilhameMovimentadoV2Schema, valeNaEntrada)).not.toEqual([]);
    expect(problemas(payloadVasilhameMovimentadoSchema, valeNaEntrada)).toEqual([]);
    const valeSemLinha = com('vasilhame.movimentado.payload.json', (p) => {
      p.movimentos_vasilhame.destino = 'vale';
      p.movimentos_vasilhame.vale_id = '01a1875f-0000-7000-8000-0000000000e1';
    });
    expect(problemas(payloadVasilhameMovimentadoV2Schema, valeSemLinha)).not.toEqual([]);
    // O vale bem formado passa: exatamente o vale do `vale_id` (o id comparado sem caixa) e um movimento.
    const valeCerto = com('vasilhame.movimentado.payload.json', (p) => {
      p.movimentos_vasilhame.destino = 'vale';
      p.movimentos_vasilhame.vale_id = '01a1875f-0000-7000-8000-0000000000e1';
      p.vales = [{ id: '01A1875F-0000-7000-8000-0000000000E1' }];
      p.movimentos_vale = [{ vale_id: '01a1875f-0000-7000-8000-0000000000e1', tipo: 'emissao' }];
    });
    expect(problemas(payloadVasilhameMovimentadoV2Schema, valeCerto)).toEqual([]);
    // Dois vales, ou um vale de outro id, continuam recusados.
    const doisVales = { ...valeCerto, vales: [...(valeCerto.vales as object[]), { id: 'outro' }] };
    expect(problemas(payloadVasilhameMovimentadoV2Schema, doisVales)).toEqual([
      'vales: um vale, o do vale_id',
    ]);
    const outroVale = { ...valeCerto, vales: [{ id: '01a1875f-0000-7000-8000-0000000000e2' }] };
    expect(problemas(payloadVasilhameMovimentadoV2Schema, outroVale)).toEqual([
      'vales: um vale, o do vale_id',
    ]);
  });

  it('o conteúdo do vale do destino vale (F3-B49): o vale-compra sem origem e a emissão do valor original', () => {
    const nome = 'vasilhame.movimentado.vale.payload.json';
    expect(problemas(valeDoVasilhameSchema, ler(nome))).toEqual([]);
    const troca = com(nome, (p) => {
      p.vales[0].tipo = 'vale_troca';
      p.vales[0].origem_tipo = 'troca';
    });
    expect(problemas(valeDoVasilhameSchema, troca)).toEqual([
      'vales.0.tipo: Invalid input: expected "vale_compra"',
      'vales.0.origem_tipo: Invalid input: expected "manual"',
    ]);
    const comOrigem = com(nome, (p) => {
      p.vales[0].origem_id = p.movimentos_vasilhame.id;
    });
    expect(problemas(valeDoVasilhameSchema, comOrigem)).toEqual([
      'vales.0.origem_id: crédito dos cascos sem origem',
    ]);
    const valorDiferente = com(nome, (p) => {
      p.movimentos_vale[0].valor = '8.00';
    });
    expect(problemas(valeDoVasilhameSchema, valorDiferente)).toEqual([
      'movimentos_vale.0.valor: a emissão é o valor original do vale',
    ]);
    const daTroca = com(nome, (p) => {
      p.movimentos_vale[0].troca_id = '01a1875f-0000-7000-8000-0000000000e9';
    });
    expect(problemas(valeDoVasilhameSchema, daTroca)).toEqual([
      'movimentos_vale.0: movimento avulso sem venda, pagamento nem troca',
    ]);
    const doisMovimentos = com(nome, (p) => {
      p.movimentos_vale.push({ ...p.movimentos_vale[0], id: '01a1875f-0000-7000-8000-0000000000ea' });
    });
    expect(problemas(valeDoVasilhameSchema, doisMovimentos)).not.toEqual([]);
  });
});

describe('vales avulsos: vale.emitido, vale.utilizado e vale.cancelado v1 (F3-B41; SYNC 9.17)', () => {
  it('uma versão cada, agregado vale pelo id do vale', () => {
    for (const [tipo, nome] of [
      ['vale.emitido', 'vale.emitido.payload.json'],
      ['vale.utilizado', 'vale.utilizado.payload.json'],
      ['vale.cancelado', 'vale.cancelado.payload.json'],
    ] as const) {
      const contrato = CONTRATOS_EVENTOS[tipo];
      expect(Object.keys(contrato.versoes)).toEqual(['1']);
      expect(contrato.agregadoTipo).toBe('vale');
      const p = contrato.versoes[1].parse(ler(nome));
      expect((contrato.agregadoId as (p: unknown) => string)(p)).toBe('01a187b0-4a1b-7c2d-8e3f-4a5b6c7d8e01');
    }
  });

  it('vale.emitido: só a emissão avulsa, com o movimento do valor original e o formato do código e do resumo', () => {
    const nome = 'vale.emitido.payload.json';
    const recusa = (mudar: Parameters<typeof com>[1]) =>
      expect(payloadValeEmitidoSchema.safeParse(com(nome, mudar)).success).toBe(false);
    recusa((p) => (p.vales[0].origem_tipo = 'troca'));
    recusa((p) => (p.vales[0].origem_id = '01a187b0-4a1b-7c2d-8e3f-4a5b6c7d8e09'));
    recusa((p) => (p.vales[0].codigo = 'VC01020000008'));
    recusa((p) => (p.vales[0].conferencia_hash = '1234'));
    recusa(
      (p) => (p.vales[0].conferencia_hash = 'pbkdf2-sha256$999$AAECAwQFBgcICQoLDA0ODw$' + 'a'.repeat(43)),
    );
    recusa((p) => (p.vales[0].valor_original = '0.00'));
    recusa((p) => (p.movimentos_vale[0].valor = '20.00'));
    recusa((p) => (p.movimentos_vale[0].vale_id = '01a187b0-4a1b-7c2d-8e3f-4a5b6c7d8e09'));
    recusa((p) => (p.movimentos_vale[0].tipo = 'utilizacao'));
    recusa((p) => (p.movimentos_vale[0].venda_id = '01a187b0-4a1b-7c2d-8e3f-4a5b6c7d8e09'));
    recusa((p) => p.vales.push(p.vales[0]));
    recusa((p) => (p.movimentos_vale = []));
    // Sem a conferência (o vale da nuvem, ou o caixa sem a chave ligada): aceito.
    expect(
      payloadValeEmitidoSchema.safeParse(com(nome, (p) => (p.vales[0].conferencia_hash = null))).success,
    ).toBe(true);
  });

  it('vale.utilizado: só o resgate em dinheiro, sem venda nem troca, com a saída da gaveta do mesmo valor', () => {
    const nome = 'vale.utilizado.payload.json';
    const recusa = (mudar: Parameters<typeof com>[1]) =>
      expect(payloadValeUtilizadoSchema.safeParse(com(nome, mudar)).success).toBe(false);
    recusa((p) => (p.movimentos_vale[0].valor = '25.00'));
    recusa((p) => (p.movimentos_vale[0].pagamento_venda_id = '01a187b0-4a1b-7c2d-8e3f-4a5b6c7d8e09'));
    recusa((p) => (p.movimentos_vale[0].troca_id = '01a187b0-4a1b-7c2d-8e3f-4a5b6c7d8e09'));
    recusa((p) => (p.movimentos_caixa[0].tipo = 'sangria'));
    recusa((p) => (p.movimentos_caixa[0].troca_id = '01a187b0-4a1b-7c2d-8e3f-4a5b6c7d8e09'));
    recusa((p) => (p.movimentos_caixa[0].valor = '20.00'));
    recusa((p) => delete p.saldo_local_antes);
    // O caixa enxergava outro saldo (até negativo): é só registro, aceito.
    expect(
      payloadValeUtilizadoSchema.safeParse(com(nome, (p) => (p.saldo_local_antes = '-3.50'))).success,
    ).toBe(true);
  });

  it('vale.cancelado: só as colunas de cancelamento e o movimento que zera o saldo local', () => {
    const nome = 'vale.cancelado.payload.json';
    const recusa = (mudar: Parameters<typeof com>[1]) =>
      expect(payloadValeCanceladoSchema.safeParse(com(nome, mudar)).success).toBe(false);
    recusa((p) => (p.vales.status = 'ativo'));
    recusa((p) => (p.vales.motivo_cancelamento = '   '));
    recusa((p) => (p.saldo_local_antes = '20.00'));
    recusa((p) => (p.movimentos_vale[0].vale_id = '01a187b0-4a1b-7c2d-8e3f-4a5b6c7d8e09'));
    recusa((p) => (p.movimentos_vale[0].tipo = 'utilizacao'));
    // Saldo local zerado: sem movimento (`ck_movimentos_vale_valor` não aceita zero).
    expect(
      payloadValeCanceladoSchema.safeParse(
        com(nome, (p) => {
          p.saldo_local_antes = '0.00';
          p.movimentos_vale = [];
        }),
      ).success,
    ).toBe(true);
    recusa((p) => {
      p.saldo_local_antes = '0.00';
      p.movimentos_vale[0].valor = '0.00';
    });
  });
});

describe('troca.registrada v1 (F3-B43; SYNC 9.16)', () => {
  const OUTRO = '01a187b0-4a1b-7c2d-8e3f-4a5b6c7d8e09';

  it('uma versão, agregado troca pelo id da troca, nas 3 resoluções', () => {
    const contrato = CONTRATOS_EVENTOS['troca.registrada'];
    expect(Object.keys(contrato.versoes)).toEqual(['1']);
    expect(contrato.agregadoTipo).toBe('troca');
    for (const [nome, resolucao] of [
      ['troca.registrada.payload.json', 'vale_troca'],
      ['troca.registrada.troca_imediata.payload.json', 'troca_imediata'],
      ['troca.registrada.dinheiro.payload.json', 'dinheiro'],
    ] as const) {
      const p = contrato.versoes[1].parse(ler(nome));
      expect(p.trocas.resolucao).toBe(resolucao);
      expect(contrato.agregadoId(p)).toBe(p.trocas.id);
    }
  });

  it('com vale: o vale de todo o crédito, nascido da troca, com a emissão do valor original e sem saída da gaveta', () => {
    const nome = 'troca.registrada.payload.json';
    const recusa = (mudar: Parameters<typeof com>[1]) =>
      expect(payloadTrocaRegistradaSchema.safeParse(com(nome, mudar)).success).toBe(false);
    recusa((p) => (p.vales = []));
    recusa((p) => (p.movimentos_vale = []));
    recusa((p) => (p.vales[0].tipo = 'vale_compra'));
    recusa((p) => (p.vales[0].origem_tipo = 'manual'));
    recusa((p) => (p.vales[0].origem_id = OUTRO));
    recusa((p) => (p.trocas.vale_id = OUTRO));
    recusa((p) => (p.trocas.vale_id = null));
    recusa((p) => {
      p.vales[0].valor_original = '4.00';
      p.movimentos_vale[0].valor = '4.00';
    });
    recusa((p) => (p.movimentos_vale[0].valor = '4.00'));
    recusa((p) => (p.movimentos_vale[0].troca_id = null));
    recusa((p) => (p.movimentos_vale[0].pagamento_venda_id = OUTRO));
    recusa((p) => (p.movimentos_vale[0].tipo = 'utilizacao'));
    recusa((p) => (p.trocas.movimento_caixa_id = OUTRO));
    // Uma `devolucao_troca` válida junto do vale: só a regra "sem saída da gaveta" a recusa (vale e dinheiro juntos).
    const comGaveta = payloadTrocaRegistradaSchema.safeParse(
      com(nome, (p) =>
        p.movimentos_caixa.push(
          ...(ler('troca.registrada.dinheiro.payload.json').movimentos_caixa as unknown[]),
        ),
      ),
    );
    expect(comGaveta.success).toBe(false);
    expect(comGaveta.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      ['vales', 'vale-troca e troca imediata: o vale e a emissão, sem saída da gaveta'],
    ]);
    // A nuvem preenche a venda nova e o fiscal é da 3F: o caixa os manda nulos.
    recusa((p) => (p.trocas.venda_nova_id = OUTRO));
    recusa((p) => (p.trocas.documento_fiscal_id = OUTRO));
    recusa((p) => (p.trocas.status = 'cancelada'));
  });

  it('em dinheiro: a saída da gaveta da troca, na sessão dela, com o valor dela, sem vale', () => {
    const nome = 'troca.registrada.dinheiro.payload.json';
    const recusa = (mudar: Parameters<typeof com>[1]) =>
      expect(payloadTrocaRegistradaSchema.safeParse(com(nome, mudar)).success).toBe(false);
    recusa((p) => (p.movimentos_caixa = []));
    recusa((p) => (p.movimentos_caixa[0].tipo = 'sangria'));
    recusa((p) => (p.movimentos_caixa[0].troca_id = null));
    recusa((p) => (p.movimentos_caixa[0].valor = '2.00'));
    recusa((p) => (p.movimentos_caixa[0].sessao_caixa_id = OUTRO));
    recusa((p) => (p.trocas.movimento_caixa_id = OUTRO));
    recusa((p) => (p.trocas.vale_id = OUTRO));
    recusa((p) => {
      const comVale = ler('troca.registrada.payload.json');
      p.vales = comVale.vales;
      p.movimentos_vale = comVale.movimentos_vale;
    });
  });

  it('os itens: da troca, sem sequência repetida, com o item de origem quando há venda e somando o valor da troca', () => {
    const nome = 'troca.registrada.payload.json';
    const recusa = (mudar: Parameters<typeof com>[1]) =>
      expect(payloadTrocaRegistradaSchema.safeParse(com(nome, mudar)).success).toBe(false);
    recusa((p) => (p.itens_troca = []));
    recusa((p) => (p.itens_troca[0].troca_id = OUTRO));
    recusa((p) => (p.itens_troca[0].quantidade = '0.000'));
    recusa((p) => (p.itens_troca[0].valor_total = '4.00'));
    recusa((p) => (p.itens_troca[0].destino = 'vendavel'));
    recusa((p) => (p.itens_troca[0].item_venda_origem_id = null));
    // A cópia leva metade da quantidade e do valor (a soma continua a da troca): só a regra da duplicidade recusa.
    const repetido = (mudar: (item: Record<string, unknown>) => void) =>
      payloadTrocaRegistradaSchema
        .safeParse(
          com(nome, (p) => {
            p.itens_troca[0].quantidade = '1.000';
            p.itens_troca[0].valor_total = '2.25';
            const copia = { ...p.itens_troca[0] };
            mudar(copia);
            p.itens_troca.push(copia);
          }),
        )
        .error?.issues.map((i) => [i.path.join('.'), i.message]);
    expect(repetido((c) => (c.id = OUTRO))).toEqual([['itens_troca.1.sequencia', 'sequência repetida']]);
    expect(repetido((c) => (c.sequencia = 2))).toEqual([['itens_troca.1.id', 'item repetido']]);
    // A venda de origem e a marca "sem venda de origem" andam juntas.
    recusa((p) => (p.trocas.sem_venda_origem = true));
    recusa((p) => (p.trocas.venda_origem_id = null));
    // Sem venda de origem (D92): nenhum item cita item de origem.
    expect(
      payloadTrocaRegistradaSchema.safeParse(
        com(nome, (p) => {
          p.trocas.venda_origem_id = null;
          p.trocas.sem_venda_origem = true;
          p.itens_troca[0].item_venda_origem_id = null;
        }),
      ).success,
    ).toBe(true);
    // Duas linhas do mesmo item de origem (uma ao estoque, outra à avaria): aceitas, somando o valor.
    expect(
      payloadTrocaRegistradaSchema.safeParse(
        com(nome, (p) => {
          p.itens_troca[0].quantidade = '1.000';
          p.itens_troca[0].valor_total = '2.25';
          p.itens_troca.push({
            ...p.itens_troca[0],
            id: OUTRO,
            sequencia: 2,
            destino: 'estoque',
            motivo: null,
          });
        }),
      ).success,
    ).toBe(true);
  });
});

describe('orcamento.* v1 (F3-B60; SYNC 9.19)', () => {
  const nome = 'orcamento.criado_no_caixa.payload.json';
  const OUTRO = '01a187b0-4a1b-7c2d-8e3f-4a5b6c7d8e09';

  it('os itens são do orçamento, com sequência e id próprios; nasce aberto, do caixa', () => {
    const recusa = (mudar: Parameters<typeof com>[1]) =>
      expect(payloadOrcamentoCriadoNoCaixaSchema.safeParse(com(nome, mudar)).success).toBe(false);
    recusa((p) => (p.itens_orcamento[0].orcamento_id = OUTRO));
    recusa((p) => p.itens_orcamento.push({ ...p.itens_orcamento[0], id: OUTRO }));
    recusa((p) => p.itens_orcamento.push({ ...p.itens_orcamento[0], sequencia: 2 }));
    recusa((p) => (p.itens_orcamento = []));
    recusa((p) => (p.orcamentos.status = 'convertido'));
    recusa((p) => (p.orcamentos.origem = 'erp'));
    recusa((p) => (p.orcamentos.origem_terminal_id = null));
    recusa((p) => (p.orcamentos.nome = '  '));
    recusa((p) => (p.orcamentos.dias_validade = 366));
    recusa((p) => (p.orcamentos.desconto_pct = '100.0100'));
    recusa((p) => (p.itens_orcamento[0].quantidade = '0.000'));
    expect(
      payloadOrcamentoCriadoNoCaixaSchema.safeParse(
        com(nome, (p) => p.itens_orcamento.push({ ...p.itens_orcamento[0], id: OUTRO, sequencia: 3 })),
      ).success,
    ).toBe(true);
  });

  it('a conversão leva o orçamento, a venda e o instante; o agregado é o orçamento', () => {
    const p = ler('orcamento.convertido.payload.json');
    const contrato = CONTRATOS_EVENTOS['orcamento.convertido'];
    expect(contrato.agregadoId(payloadOrcamentoConvertidoSchema.parse(p))).toBe(p.orcamento_id);
    expect(CONTRATOS_EVENTOS['orcamento.criado_no_caixa'].agregadoTipo).toBe('orcamento');
    expect(payloadOrcamentoConvertidoSchema.safeParse({ ...p, convertido_em: '2026-11-01' }).success).toBe(
      false,
    );
  });
});

describe('crediario.* v1 (F4-B21; SYNC 9.25; PDV 16.13)', () => {
  const nome = 'crediario.recebido.payload.json';
  const OUTRO = '01a187b0-4a1b-7c2d-8e3f-4a5b6c7d8e09';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lerLinhas = (n: string) => lerFixtureSync<Record<string, any>>(n);
  const aceito = (p: unknown) => expect(problemas(payloadCrediarioRecebidoSchema, p)).toEqual([]);
  const recusado = (p: unknown) => expect(payloadCrediarioRecebidoSchema.safeParse(p).success).toBe(false);

  it('o exemplo da SYNC 9.25 passa como está (o pagamento com só as chaves do exemplo)', () => {
    const p = lerLinhas(nome);
    const exemplo = structuredClone(p);
    const pg = exemplo.pagamentos_recebimento_crediario[0];
    for (const chave of Object.keys(pg)) {
      if (
        ![
          'id',
          'recebimento_crediario_id',
          'sequencia',
          'forma_pagamento_id',
          'descricao_forma',
          'meio_pagamento_fiscal',
          'tipo_forma',
          'valor',
          'valor_recebido',
          'troco',
          'parcelas',
          'status',
          'lanca_quitada',
          'taxa_pct',
          'tef_transacao_id',
          'pix_cobranca_id',
        ].includes(chave)
      )
        delete pg[chave];
    }
    aceito(exemplo);
    const lido = payloadCrediarioRecebidoSchema.parse(exemplo);
    expect(CONTRATOS_EVENTOS['crediario.recebido'].agregadoId(lido)).toBe(p.recebimentos_crediario.id);
    expect(CONTRATOS_EVENTOS['crediario.recebido'].agregadoTipo).toBe('recebimento_crediario');
    expect(lido.saldo_local_antes).toBe('300.00');
  });

  it('PDV 16.13: as somas não recusam (valor acima e o troco do dinheiro passam; o excedente é da nuvem)', () => {
    // Valor acima do que as parcelas somam: o caixa recusa ("Valor acima do saldo devedor"), a nuvem não (P6).
    aceito(com(nome, (p) => (p.recebimentos_crediario.valor_total = '999.99')));
    // Dinheiro com troco: aceito.
    aceito(com(nome, (p) => (p.pagamentos_recebimento_crediario[0].troco = '50.00')));
    // O saldo que o caixa via pode ser negativo (crédito do cliente) e é obrigatório.
    aceito(com(nome, (p) => (p.saldo_local_antes = '-10.00')));
    recusado(com(nome, (p) => delete p.saldo_local_antes));
  });

  it('recusa o que o caixa nunca gera', () => {
    // Parcela repetida (seria baixada duas vezes), inclusive só pela caixa das letras.
    recusado(
      com(
        nome,
        (p) =>
          (p.recebimentos_crediario.parcelas[1].parcela_financeira_id =
            p.recebimentos_crediario.parcelas[0].parcela_financeira_id),
      ),
    );
    recusado(
      com(nome, (p) => {
        const l = p.recebimentos_crediario.parcelas;
        l[1].parcela_financeira_id = String(l[0].parcela_financeira_id).toUpperCase();
      }),
    );
    // Troco fora do dinheiro.
    recusado(
      com(nome, (p) => {
        const pg = p.pagamentos_recebimento_crediario[0];
        pg.tipo_forma = 'pix';
        pg.troco = '1.00';
      }),
    );
    // Formas fora do recebimento (o crediário não paga crediário; o vale não entra).
    for (const forma of ['crediario', 'vale', 'boleto', 'consumo_interno']) {
      recusado(com(nome, (p) => (p.pagamentos_recebimento_crediario[0].tipo_forma = forma)));
    }
    recusado(com(nome, (p) => (p.pagamentos_recebimento_crediario[0].recebimento_crediario_id = OUTRO)));
    recusado(
      com(nome, (p) =>
        p.pagamentos_recebimento_crediario.push({ ...p.pagamentos_recebimento_crediario[0], id: OUTRO }),
      ),
    );
    recusado(
      com(nome, (p) =>
        p.pagamentos_recebimento_crediario.push({ ...p.pagamentos_recebimento_crediario[0], sequencia: 2 }),
      ),
    );
    recusado(com(nome, (p) => (p.pagamentos_recebimento_crediario = [])));
    recusado(com(nome, (p) => (p.recebimentos_crediario.parcelas = [])));
    recusado(com(nome, (p) => (p.recebimentos_crediario.valor_total = '0.00')));
    recusado(com(nome, (p) => (p.recebimentos_crediario.valor_juros = '-1.00')));
    recusado(
      com(nome, (p) => {
        const l = p.recebimentos_crediario.parcelas[1];
        l.valor_principal = '0.00';
        l.juros = '0.00';
        l.multa = '0.00';
      }),
    );
    // Nasce sem cancelamento e sem estorno (o cancelamento é o outro evento).
    recusado(com(nome, (p) => (p.recebimentos_crediario.cancelado = true)));
    recusado(com(nome, (p) => (p.recebimentos_crediario.motivo_cancelamento = 'x')));
    recusado(com(nome, (p) => (p.pagamentos_recebimento_crediario[0].status = 'estornado')));
    // Duas formas na ordem do caixa: aceitas.
    aceito(
      com(nome, (p) => {
        const pg = p.pagamentos_recebimento_crediario[0];
        pg.valor = '100.00';
        pg.valor_recebido = '100.00';
        pg.troco = '0.00';
        p.pagamentos_recebimento_crediario.push({
          ...pg,
          id: OUTRO,
          sequencia: 2,
          tipo_forma: 'pix',
          valor: '52.40',
          valor_recebido: null,
        });
      }),
    );
  });

  it('o cancelamento leva as colunas do cancelamento, a sessão e cada pagamento estornado', () => {
    const c = 'crediario.recebimento_cancelado.payload.json';
    const s = payloadCrediarioRecebimentoCanceladoSchema;
    const p = lerLinhas(c);
    expect(CONTRATOS_EVENTOS['crediario.recebimento_cancelado'].agregadoId(s.parse(p))).toBe(
      p.recebimentos_crediario.id,
    );
    const recusa = (mudar: Parameters<typeof com>[1]) =>
      expect(s.safeParse(com(c, mudar)).success).toBe(false);
    recusa((x) => delete x.sessao_caixa_cancelamento_id);
    recusa((x) => (x.recebimentos_crediario.motivo_cancelamento = '   '));
    recusa((x) => (x.recebimentos_crediario.cancelado = false));
    recusa((x) => (x.recebimentos_crediario.cancelado_por_id = null));
    recusa((x) => (x.pagamentos_recebimento_crediario[0].estorno = 'qualquer'));
    recusa((x) => (x.pagamentos_recebimento_crediario[0].status = 'aprovado'));
    recusa((x) => (x.pagamentos_recebimento_crediario = []));
    recusa((x) => x.pagamentos_recebimento_crediario.push({ ...x.pagamentos_recebimento_crediario[0] }));
  });

  it('o estorno do cancelamento: só a lista menor por forma (`ESTORNOS_RECEBIMENTO_CREDIARIO`), não a da venda', () => {
    const c = 'crediario.recebimento_cancelado.payload.json';
    const s = payloadCrediarioRecebimentoCanceladoSchema;
    const comEstorno = (estorno: string) =>
      s.safeParse(com(c, (x) => (x.pagamentos_recebimento_crediario[0].estorno = estorno))).success;
    const aceitos = new Set<string>(Object.values(ESTORNOS_RECEBIMENTO_CREDIARIO).flat());
    // Cada estorno da união passa no zod (o handler confere a forma gravada do pagamento).
    for (const e of aceitos) expect(comEstorno(e), e).toBe(true);
    // Os da 9.9 que ficam de fora: o técnico, o O22 e os só da venda.
    const deFora = ESTORNOS_PAGAMENTO.filter((e) => !aceitos.has(e));
    expect([...deFora].sort()).toEqual(
      [
        'credito_cancelado',
        'devolvido_em_dinheiro',
        'dinheiro_nao_devolvido',
        'transferido',
        'vale_restituido',
      ].sort(),
    );
    for (const e of deFora) expect(comEstorno(e), e).toBe(false);
    // O dinheiro só volta em dinheiro; o PIX e o cartão, pela forma deles.
    expect(ESTORNOS_RECEBIMENTO_CREDIARIO.dinheiro).toEqual(['dinheiro_devolvido']);
    expect(ESTORNOS_RECEBIMENTO_CREDIARIO.pix).not.toContain('dinheiro_devolvido');
    expect(ESTORNOS_RECEBIMENTO_CREDIARIO.cartao_credito).not.toContain('dinheiro_devolvido');
  });
});
