/**
 * Os construtores dos eventos do caixa para os testes do financeiro (extraídos do `financeiro-comparacao.test.ts`,
 * F4-B19b, para o teste do mês simulado, F4-B20): o terminal ativado pela rota real, o `push` que exige `aplicado` em
 * todos os eventos e os payloads do `caixa.aberto`, `caixa.fechado`, `caixa.reforco`/`caixa.sangria`,
 * `caixa.movimento_cancelado`, `venda.finalizada`, `venda.cancelada` e `troca.registrada` (em dinheiro ou em vale), como
 * o PDV manda.
 *
 * O contexto (`ContextoMassaCaixa`) é lido **a cada chamada** (os testes montam o ambiente no `beforeAll`, depois de
 * criar os construtores no topo do arquivo). Cada terminal (`Ponto`) é de uma loja e tem o dia operacional dele
 * (`dia`, o padrão do contexto); com `relogio` (milissegundos), os instantes dos eventos saem desse relógio, um minuto
 * depois do outro (o mês simulado põe cada turno no dia dele); sem ele, os de agora (`agora()` e `horasAtras(h)`), como
 * o teste da comparação sempre fez. As somas de dinheiro são em decimal (`dec` do shared), nunca em `number`.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  CONTRATOS_EVENTOS,
  dec,
  decTexto,
  ESTORNOS_COM_MOVIMENTO_CAIXA,
  jcs,
  montarCodigoVale,
  respostaPushSchema,
  VERSAO_PDV_LE_STATUS_VENDA,
  type Ativar,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { expect } from 'vitest';
import { consultar, type Ambiente, type EmpresaTeste } from '../integracao/ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
export const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;

export type Payload = Record<string, unknown>;

/** O que os construtores leem do teste (a cada chamada). */
export interface ContextoMassaCaixa {
  amb: Ambiente;
  emp: EmpresaTeste;
  tokenAdmin: string;
  operador: string;
  produto: string;
  /** A forma Dinheiro (a devolução em dinheiro de outra forma vai nela). */
  dinheiro: string;
  /** A loja dos terminais novos quando `novoPonto` não recebe uma. */
  loja: string;
  /** O dia operacional padrão dos terminais. */
  dia: string;
}

export interface Ponto {
  loja: string;
  /** O código da loja no número de exibição da venda (`L01-C02-000123`). */
  codigoLoja: number;
  caixa: string;
  numero: number;
  terminal: string;
  token: string;
  seq: number;
  venda: number;
  /** O último número de vale emitido no caixa (o código do vale da troca, `montarCodigoVale`). */
  vale: number;
  /** O dia operacional dos documentos do turno. */
  dia: string;
  /** O relógio do turno (ms); `null` = os instantes de agora. */
  relogio: number | null;
}

export interface FormaContada {
  forma: string;
  tipo: string;
  calculado: string;
  digitado: string;
  descricao?: string;
  quantidade?: number;
}

export interface PagamentoTeste {
  forma: string;
  tipo: string;
  valor: string;
  extra?: Payload;
}

type Resultado = { status: string; erro?: { codigo: string }; resultado?: Record<string, unknown> };

/** A soma de textos de dinheiro em decimal (`dec`), com 2 casas: nada de dinheiro passa por `number`. */
export const somar = (valores: readonly string[]): string =>
  decTexto(
    valores.reduce((s, v) => s.plus(dec(v)), dec(0)),
    2,
  );

/** O estorno "no meio original" de cada forma (o dinheiro devolvido da gaveta; o cartão na maquininha). */
export const ESTORNO_NO_MEIO: Record<string, string> = {
  dinheiro: 'dinheiro_devolvido',
  pix: 'pix_devolucao_manual',
  cartao_debito: 'pos_cancelado_na_maquininha',
  cartao_credito: 'pos_cancelado_na_maquininha',
  crediario: 'credito_cancelado',
};
const COM_MOVIMENTO: readonly string[] = ESTORNOS_COM_MOVIMENTO_CAIXA;

/** O resumo de conferência do vale (PBKDF2 do código; o push só guarda o texto). */
const RESUMO_VALE = 'pbkdf2-sha256$100000$AAECAwQFBgcICQoLDA0ODw$ikJeRxkRQc7UOPfs4DsxnbzhKgJRKFj4QIXFxhkGzJY';

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const agora = () => new Date().toISOString();
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

export function massaCaixa(contexto: () => ContextoMassaCaixa) {
  const c = contexto;
  const bearer = (token = c().tokenAdmin) => ({ Authorization: `Bearer ${token}` });
  let numeroCaixa = 0;

  /** O próximo instante do turno (um minuto depois do anterior) ou, sem relógio, o de agora. */
  const instante = (p: Ponto) => {
    if (p.relogio === null) return agora();
    p.relogio += 60_000;
    return new Date(p.relogio).toISOString();
  };
  /** Sem relógio, `h` horas atrás (o que o teste da comparação usava); com ele, o próximo instante do turno. */
  const antes = (p: Ponto, h: number) => (p.relogio === null ? horasAtras(h) : instante(p));

  function cabecalhos(tk?: string) {
    return {
      ...(tk ? { Authorization: `Bearer ${tk}` } : {}),
      'X-Genesis-Protocolo': '1',
      'X-Genesis-App-Versao': '1.0.0',
      'X-Genesis-Plataforma': 'windows_x64',
      'X-Requisicao-Id': uuidv7(),
      'X-Genesis-Hora-Local': new Date().toISOString(),
      'X-Genesis-Id-Hardware': ATIVAR.maquina.id_hardware,
    };
  }

  const linhaDoPonto = (p: Ponto) => ({
    loja_id: p.loja,
    caixa_id: p.caixa,
    numero_caixa: p.numero,
    terminal_id: p.terminal,
  });

  function evento(p: Ponto, tipo: keyof typeof CONTRATOS_EVENTOS, payload: Payload, versao = 1) {
    const contrato = CONTRATOS_EVENTOS[tipo];
    return {
      evento_id: uuidv7(),
      sequencia: ++p.seq,
      tipo,
      versao_schema: versao,
      agregado_tipo: contrato.agregadoTipo,
      agregado_id: (contrato.agregadoId as (x: unknown) => string)(payload),
      dependencias: [],
      ocorrido_em: p.relogio === null ? agora() : new Date(p.relogio).toISOString(),
      relogio_confiavel: true,
      usuario_id: c().operador,
      contexto: { loja_id: p.loja, caixa_id: p.caixa, numero_caixa: p.numero, versao_app: '1.0.0' },
      payload,
      payload_sha256: createHash('sha256').update(jcs(payload), 'utf8').digest('hex'),
    };
  }

  async function pushOk(p: Ponto, eventos: unknown[]): Promise<Resultado[]> {
    const r = await c()
      .amb.http()
      .post('/sync/push')
      .set(cabecalhos(p.token))
      .send({ lote_id: uuidv7(), terminal_id: p.terminal, enviado_em: agora(), eventos });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    respostaPushSchema.parse(r.body);
    const resultados = r.body.resultados as Resultado[];
    expect(
      resultados.map((x) => x.status),
      JSON.stringify(resultados),
    ).toEqual(eventos.map(() => 'aplicado'));
    return resultados;
  }

  const idDe = async (texto: string, params: unknown[] = []) =>
    ((await consultar<{ id: string }>(c().emp.nomeBanco, texto, params))[0] as { id: string }).id;

  /** Um caixa novo na loja (a do contexto, sem `loja`) e o terminal ativado nele pela rota real. */
  async function novoPonto(loja?: { id: string; codigo: number }): Promise<Ponto> {
    const { amb, emp } = c();
    const lojaId = loja?.id ?? c().loja;
    const numero = ++numeroCaixa;
    const caixa = await idDe(
      'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
      [lojaId, numero, `Caixa ${String(numero).padStart(2, '0')}`],
    );
    const g = await amb
      .http()
      .post('/api/terminais/ativacoes')
      .set(bearer())
      .send({ lojaId, caixaId: caixa, descricao: 'PC do balcão', validadeHoras: 24 });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    const r = await amb
      .http()
      .post('/sync/ativar')
      .set(cabecalhos())
      .send({
        ...ATIVAR,
        codigo_empresa: emp.codigo,
        codigo_ativacao: g.body.codigo,
        requisicao_ativacao_id: uuidv7(),
        chave_backup_publica: spki(generateKeyPairSync('x25519').publicKey),
        chave_publica_terminal: { algoritmo: 'x25519', chave: spki(generateKeyPairSync('x25519').publicKey) },
      });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return {
      loja: lojaId,
      codigoLoja: loja?.codigo ?? 1,
      caixa,
      numero,
      terminal: r.body.terminal_id,
      token: r.body.token,
      seq: 0,
      venda: 0,
      vale: 0,
      dia: c().dia,
      relogio: null,
    };
  }

  /** O terminal em dia (o ERP cancela a venda do caixa só com ele lendo o status da venda, F3-B29). */
  const terminalEmDia = (p: Ponto) =>
    consultar(
      c().emp.nomeBanco,
      `update terminais set ultimo_contato_em = now(), eventos_pendentes = 0, versao_app = $2,
              vendas_cancelamento_pendente = '{}'::uuid[]
        where id = $1`,
      [p.terminal, VERSAO_PDV_LE_STATUS_VENDA],
    );

  const movimento = (p: Ponto, sessao: string, tipo: string, valor: string, extra: Payload = {}) => ({
    id: uuidv7(),
    sessao_caixa_id: sessao,
    ...linhaDoPonto(p),
    tipo,
    forma_pagamento_id: null,
    valor,
    operador_id: c().operador,
    quem_retira_usuario_id: null,
    quem_retira_nome: null,
    observacao: null,
    inf_adicionais: null,
    ocorrido_em: instante(p),
    autorizado_por_id: null,
    troca_id: null,
    cancelado: false,
    ...extra,
  });

  function abertura(p: Ponto, fundo: string, extra: Payload = {}) {
    const id = uuidv7();
    return {
      sessoes_caixa: {
        id,
        ...linhaDoPonto(p),
        operador_id: c().operador,
        status: 'aberta',
        dia_operacional: p.dia,
        aberta_em: antes(p, 6),
        abertura_automatica: false,
        fundo_troco: fundo,
        sessao_anterior_id: null,
        valor_recebido_anterior: null,
        diferenca_recebimento: null,
        fechada_em: null,
        ...extra,
      },
      movimentos_caixa: fundo === '0.00' ? [] : [movimento(p, id, 'abertura', fundo)],
      contagem_cedulas: null,
    };
  }

  /** O fechamento (zera o caixa, com a sangria de fechamento) ou a troca de turno (deixa o `valorCaixa`). */
  function fechamento(
    p: Ponto,
    sessao: string,
    opcoes: {
      tipo?: 'fechamento' | 'troca_turno';
      sangria?: string;
      valorCaixa?: string;
      formas?: FormaContada[];
    } = {},
  ) {
    const tipo = opcoes.tipo ?? 'fechamento';
    const zera = tipo === 'fechamento';
    const sangria = opcoes.sangria ?? '0.00';
    const formas = opcoes.formas ?? [];
    const id = uuidv7();
    const soma = (campo: 'calculado' | 'digitado') => somar(formas.map((f) => f[campo]));
    const fechadaEm = instante(p);
    return {
      sessoes_caixa: { id: sessao, status: 'fechada', fechada_em: fechadaEm },
      fechamentos_caixa: {
        id,
        sessao_caixa_id: sessao,
        ...linhaDoPonto(p),
        tipo,
        zera_caixa: zera,
        usuario_anterior_id: c().operador,
        usuario_subsequente_id: null,
        valor_caixa: opcoes.valorCaixa ?? '0.00',
        total_calculado: soma('calculado'),
        total_digitado: soma('digitado'),
        justificativa: null,
        recontagem: false,
        fechamento_cego: true,
        ocorrido_em: fechadaEm,
        dia_operacional: p.dia,
        resumo: { qtd_vendas: 0, total_vendas: '0.00', ultima_sequencia_evento: Math.max(1, p.seq) },
      },
      fechamentos_caixa_formas: formas.map((f) => ({
        id: uuidv7(),
        fechamento_id: id,
        forma_pagamento_id: f.forma,
        descricao_forma: f.descricao ?? 'Dinheiro',
        tipo_forma: f.tipo,
        valor_calculado: f.calculado,
        valor_digitado: f.digitado,
        quantidade_pagamentos: f.quantidade ?? 0,
        preenchido_automatico: false,
        valor_primeira_contagem: null,
      })),
      movimentos_caixa:
        zera && sangria !== '0.00'
          ? [movimento(p, sessao, 'sangria_fechamento', sangria, { quem_retira_nome: 'MARIA' })]
          : [],
    };
  }

  const sangriaOuReforco = (m: ReturnType<typeof movimento>) => ({
    movimentos_caixa: m,
    dinheiro_estimado_antes: '1000.00',
    contagem_cedulas: null,
  });

  const cancelarMovimento = (p: Ponto, id: string) => ({
    movimentos_caixa: {
      id,
      cancelado: true,
      cancelado_em: instante(p),
      cancelado_por_id: c().operador,
      autorizado_cancelamento_por_id: c().operador,
      motivo_cancelamento: 'Valor digitado errado',
    },
  });

  function venda(p: Ponto, sessao: string, pagamentos: PagamentoTeste[], clienteId: string | null = null) {
    const id = uuidv7();
    const numero = ++p.venda;
    const finalizada = antes(p, 3);
    const total = somar(pagamentos.map((pg) => pg.valor));
    const troco = somar(pagamentos.map((pg) => (typeof pg.extra?.troco === 'string' ? pg.extra.troco : '0')));
    return {
      vendas: {
        id,
        numero,
        numero_exibicao: `L${String(p.codigoLoja).padStart(2, '0')}-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
        ...linhaDoPonto(p),
        sessao_caixa_id: sessao,
        tipo: 'pdv',
        status: 'finalizada',
        dia_operacional: p.dia,
        operador_id: c().operador,
        cliente_id: clienteId,
        subtotal_bruto: total,
        total,
        ...(dec(troco).isZero() ? {} : { troco }),
        iniciada_em: finalizada,
        finalizada_em: finalizada,
      },
      itens_venda: [
        {
          id: uuidv7(),
          venda_id: id,
          sequencia: 1,
          produto_id: c().produto,
          descricao: 'ITEM DE TESTE',
          unidade: 'UN',
          // O preço é 10,0000: a quantidade é o total ÷ 10 (30,00 = 3,000 un.).
          quantidade: decTexto(dec(total).div(10), 3),
          preco_tabela: '10.0000',
          preco_unitario: '10.0000',
          valor_bruto: total,
          valor_liquido: total,
          incluido_em: finalizada,
          componentes_estoque: [],
        },
      ],
      pagamentos_venda: pagamentos.map((pg, n) => ({
        id: uuidv7(),
        venda_id: id,
        sequencia: n + 1,
        forma_pagamento_id: pg.forma,
        descricao_forma: pg.tipo,
        meio_pagamento_fiscal: '99',
        tipo_forma: pg.tipo,
        valor: pg.valor,
        lanca_quitada: ['dinheiro', 'pix', 'consumo_interno', 'vale'].includes(pg.tipo),
        ...pg.extra,
      })),
      parcelas_venda: [] as Payload[],
    };
  }

  type Venda = ReturnType<typeof venda>;

  /**
   * `venda.cancelada` na sessão dada: o `estorno` de cada pagamento e uma linha `estorno_venda` por forma dos efetivados
   * (o dinheiro devolvido sai da gaveta; o cartão cancelado na maquininha vai na forma dele).
   */
  function cancelamento(p: Ponto, sessao: string, v: Venda, estorno?: string) {
    const canceladaEm = instante(p);
    const pagamentos = v.pagamentos_venda.map((pg) => ({
      id: pg.id,
      status: 'estornado',
      estorno: estorno ?? ESTORNO_NO_MEIO[pg.tipo_forma]!,
    }));
    const porForma = new Map<string, string[]>();
    v.pagamentos_venda.forEach((pg, n) => {
      const e = pagamentos[n]!.estorno;
      if (!COM_MOVIMENTO.includes(e)) return;
      const forma = e === 'devolvido_em_dinheiro' ? c().dinheiro : pg.forma_pagamento_id;
      porForma.set(forma, [...(porForma.get(forma) ?? []), pg.valor]);
    });
    return {
      vendas: {
        id: v.vendas.id,
        status: 'cancelada',
        cancelada_em: canceladaEm,
        cancelada_por_id: c().operador,
        cancelamento_autorizado_por_id: c().operador,
        motivo_cancelamento: 'Cliente desistiu da compra',
        cancelamento_origem: 'pdv',
      },
      sessao_caixa_cancelamento_id: sessao,
      pagamentos_venda: pagamentos,
      movimentos_caixa: [...porForma].map(([forma, valores]) =>
        movimento(p, sessao, 'estorno_venda', somar(valores), {
          forma_pagamento_id: forma,
          observacao: `Estorno da venda ${v.vendas.numero_exibicao}`,
          autorizado_por_id: c().operador,
          ocorrido_em: canceladaEm,
        }),
      ),
      transacoes_tef: [],
    };
  }

  /**
   * A troca de 1 un. do item da venda (R$ 10,00): em dinheiro da gaveta (a linha `devolucao_troca`) ou em **vale-troca**
   * (o vale emitido na hora, com o movimento de emissão, sem dinheiro nenhum; o `vale_id` volta no `trocas.vale_id`).
   */
  function troca(p: Ponto, sessao: string, v: Venda, resolucao: 'dinheiro' | 'vale_troca') {
    const id = uuidv7();
    const ocorrida = antes(p, 2);
    const emVale = resolucao === 'vale_troca';
    const movimentoCaixaId = emVale ? null : uuidv7();
    const valeId = emVale ? uuidv7() : null;
    const item = v.itens_venda[0]!;
    const [a, m, d] = p.dia.split('-').map(Number) as [number, number, number];
    return {
      trocas: {
        id,
        ...linhaDoPonto(p),
        sessao_caixa_id: sessao,
        venda_origem_id: v.vendas.id,
        sem_venda_origem: false,
        cliente_id: null,
        operador_id: c().operador,
        autorizado_por_id: c().operador,
        motivo: 'Embalagem danificada',
        resolucao,
        valor_total: '10.00',
        vale_id: valeId,
        venda_nova_id: null,
        movimento_caixa_id: movimentoCaixaId,
        documento_fiscal_id: null,
        ocorrida_em: ocorrida,
        status: 'registrada',
      },
      itens_troca: [
        {
          id: uuidv7(),
          troca_id: id,
          sequencia: 1,
          item_venda_origem_id: item.id,
          produto_id: item.produto_id,
          variacao_id: null,
          lote_id: null,
          quantidade: '1.000',
          valor_unitario: '10.0000',
          valor_total: '10.00',
          destino: 'estoque',
          motivo: null,
        },
      ],
      vales: emVale
        ? [
            {
              id: valeId!,
              codigo: montarCodigoVale(p.codigoLoja, p.numero, ++p.vale),
              tipo: 'vale_troca',
              pessoa_id: null,
              loja_emissao_id: p.loja,
              terminal_emissao_id: p.terminal,
              valor_original: '10.00',
              saldo: '10.00',
              // 90 dias depois do dia operacional da troca.
              validade: new Date(Date.UTC(a, m - 1, d + 90)).toISOString().slice(0, 10),
              status: 'ativo',
              origem_tipo: 'troca',
              origem_id: id,
              conferencia_hash: RESUMO_VALE,
              emitido_em: ocorrida,
              emitido_por_id: c().operador,
            },
          ]
        : [],
      movimentos_vale: emVale
        ? [
            {
              id: uuidv7(),
              vale_id: valeId!,
              tipo: 'emissao',
              valor: '10.00',
              venda_id: null,
              pagamento_venda_id: null,
              troca_id: id,
              terminal_id: p.terminal,
              usuario_id: c().operador,
              ocorrido_em: ocorrida,
            },
          ]
        : [],
      movimentos_caixa: emVale
        ? []
        : [
            movimento(p, sessao, 'devolucao_troca', '10.00', {
              id: movimentoCaixaId!,
              observacao: 'Devolução da troca',
              autorizado_por_id: c().operador,
              ocorrido_em: ocorrida,
              troca_id: id,
            }),
          ],
    };
  }

  /** A troca de 1 un. do item da venda (R$ 10,00) em dinheiro da gaveta. */
  const trocaEmDinheiro = (p: Ponto, sessao: string, v: Venda) => troca(p, sessao, v, 'dinheiro');
  /** A troca de 1 un. do item da venda (R$ 10,00) em vale-troca (o vale de R$ 10,00 para gastar depois). */
  const trocaEmVale = (p: Ponto, sessao: string, v: Venda) => troca(p, sessao, v, 'vale_troca');

  return {
    bearer,
    cabecalhos,
    evento,
    pushOk,
    novoPonto,
    terminalEmDia,
    movimento,
    abertura,
    fechamento,
    sangriaOuReforco,
    cancelarMovimento,
    venda,
    cancelamento,
    trocaEmDinheiro,
    trocaEmVale,
  };
}

export type MassaCaixa = ReturnType<typeof massaCaixa>;
export type VendaMassa = ReturnType<MassaCaixa['venda']>;
