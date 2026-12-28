/**
 * Massa comum dos relatórios de venda (REL-B1; plano "Relatórios do dia a dia" › Padrões › Testes). Tudo inventado.
 * Semeada pelo **push real** com a chave do terminal (`/sync/ativar` e `/sync/push`, as fixtures de
 * `packages/shared/testes/sync/` como em `consultas-vendas-caixa.test.ts`), nunca por insert direto nas tabelas de
 * venda. O custo de cada item é o que o push grava (sem saldo no estoque, o `preco_custo` do cadastro, SYNC 10.2).
 *
 * Lojas: "Loja Centro" (código 1), "Loja Bairro" (2) e a "Loja Treino" (9, marcada como treino). Produtos, todos em UN:
 * "Lata 350 ml" (R$ 5,00, custo 3,00), "Fardo 12 latas" (R$ 60,00, atacado R$ 55,00, custo 40,00) e "Gelo 5 kg"
 * (R$ 10,00, custo 4,00); o cliente cadastrado "Cliente Teste" (CPF de teste). Na Loja Centro, dia operacional
 * **10/11/2026** (`ESPERADO_CENTRO_10_11`, conferido à mão):
 * - **V1:** 2 Latas a 5,00 = 10,00; sem cliente; dinheiro, recebido 20,00, troco 10,00; custo 6,00;
 * - **V2:** 1 Fardo no atacado (`preco_tabela` 55,00) = 55,00, desconto no total 5,00 = 50,00; Cliente Teste; PIX;
 *   custo 40,00;
 * - **V3:** 3 Latas = 15,00 + acréscimo 1,00 = 16,00; Cliente Teste; débito com taxa 1,99%; custo 9,00;
 * - **V4:** 1 Fardo a 60,00 em dinheiro, **cancelada** depois de finalizada (forma A, dinheiro não devolvido);
 * - **V5:** 1 Gelo 10,00 às **02:30 de 11/11** (hora de Brasília), dia operacional 10/11; dinheiro; custo 4,00;
 * - mais 1 Lata (5,00) na Loja Bairro e 1 Gelo (10,00) na loja de treino, no mesmo dia, que não podem aparecer nos
 *   casos com a Loja Centro.
 *
 * **Regra dos dados extras:** o que cada bloco acrescenta (a venda sem custo, o produto de custo zero, o combo, as
 * sessões e os movimentos…) fica em **outro dia** (ex.: 12/11/2026) ou na Loja Bairro e **não muda** os números de
 * 10/11 da Loja Centro. A única exceção ao "só pelo push" é o `update vendas set custo_total = null` do caso sem custo
 * (o `tg_vendas_imutavel` permite essa coluna), escrito à parte por quem precisar.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CONTRATOS_EVENTOS, jcs, montarCodigoVale, respostaPushSchema, type Ativar } from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { expect } from 'vitest';
import { consultar, criarLoja, criarUsuario, type Ambiente, type EmpresaTeste } from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const fixture = (nome: string) => readFileSync(new URL(nome, FIXTURES), 'utf8');
const ATIVAR = JSON.parse(fixture('ativar.requisicao.json')) as Ativar;

/** O dia operacional da massa. */
export const DIA_MASSA = '2026-11-10';

/** Os números de 10/11/2026 da Loja Centro (V1, V2, V3 e V5; a V4 cancelada fora), conferidos à mão. */
export const ESPERADO_CENTRO_10_11 = {
  quantidade: 4,
  subtotalBruto: '90.00',
  descontos: '5.00',
  acrescimos: '1.00',
  total: '86.00',
  custo: '59.00',
  lucro: '27.00',
  /** 27 ÷ 86 × 100 = 31,3953… */
  lucroPct: '31.40',
  /** 27 ÷ 59 × 100 = 45,7627… */
  markupPct: '45.76',
  /** 86 ÷ 4. */
  ticketMedio: '21.50',
  canceladas: 1,
  totalCanceladas: '60.00',
} as const;

type Payload = Record<string, unknown>;

export interface PontoMassa {
  loja: string;
  codigoLoja: number;
  caixa: string;
  numero: number;
  terminal: string;
  token: string;
  seq: number;
  venda: number;
  sessao: string;
  ids: Record<string, string>;
}

export interface ProdutoMassa {
  id: string;
  codigo: number;
  nome: string;
}

export interface VendaMassa {
  id: string;
  numeroExibicao: string;
  pagamentos: string[];
}

export interface MassaVendas {
  operador: string;
  lojas: { centro: string; bairro: string; treino: string };
  pontos: { centro: PontoMassa; bairro: PontoMassa; treino: PontoMassa };
  produtos: { lata: ProdutoMassa; fardo: ProdutoMassa; gelo: ProdutoMassa };
  cliente: { id: string; codigo: number };
  formas: { dinheiro: string; pix: string; debito: string };
  vendas: { v1: VendaMassa; v2: VendaMassa; v3: VendaMassa; v4: VendaMassa; v5: VendaMassa };
  vendaBairro: VendaMassa;
  vendaTreino: VendaMassa;
  /** Aplica um evento pelo push real no caixa do ponto (para os dados extras de cada bloco). */
  aplicar(p: PontoMassa, tipo: keyof typeof CONTRATOS_EVENTOS, payload: Payload): Promise<void>;
  /** Monta uma venda finalizada (o payload do `venda.finalizada`) no ponto; `aplicar` grava. */
  venda(p: PontoMassa, dados: DadosVenda): { payload: Payload; venda: VendaMassa };
  /**
   * Um caixa novo ativado na loja (o número seguinte da empresa), **sem** sessão aberta: para os dados extras que abrem
   * e fecham as próprias sessões (o terminal só tem uma sessão aberta por vez, T11).
   */
  novoPonto(loja: string, codigoLoja: number): Promise<PontoMassa>;
}

export interface ItemMassa {
  produto: ProdutoMassa;
  quantidade: number;
  /** O preço da regra (`preco_tabela`) e o cobrado (`preco_unitario`), em R$ com 2 casas. */
  preco: string;
  origemPreco?: string;
  descontoRateado?: string;
  acrescimoRateado?: string;
  /** Campos a mais do item no payload (ex.: os `kit_*` do componente de um combo). */
  extra?: Payload;
}

export interface PagamentoMassa {
  forma: string;
  /** `consumo_interno` = a forma de baixa interna ("Avarias" do seed; F3-B52b). */
  tipo: 'dinheiro' | 'pix' | 'cartao_debito' | 'consumo_interno';
  valor: string;
  valorRecebido?: string;
  troco?: string;
  taxaPct?: string;
  /** O status do pagamento (padrão `aprovado`): o `cancelado` é a tentativa recusada antes do aprovado (REL-B6). */
  status?: 'cancelado' | 'pendente';
}

export interface DadosVenda {
  dia: string;
  /** `finalizada_em` (ISO, UTC). */
  finalizadaEm: string;
  itens: ItemMassa[];
  pagamentos: PagamentoMassa[];
  clienteId?: string | null;
  descontoTotal?: string;
  acrescimoTotal?: string;
}

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const MEIO_FISCAL: Record<PagamentoMassa['tipo'], string> = {
  dinheiro: '01',
  pix: '17',
  cartao_debito: '04',
  consumo_interno: '90',
};
const DESCRICAO_FORMA: Record<PagamentoMassa['tipo'], string> = {
  dinheiro: 'Dinheiro',
  pix: 'PIX',
  cartao_debito: 'Cartão de débito',
  consumo_interno: 'Avarias',
};
const dinheiro2 = (n: number) => n.toFixed(2);

/** Os cabeçalhos do protocolo do caixa (o `pull` do PDV no teste da Curva ABC, REL-B10, também usa). */
export function cabecalhos(tk?: string) {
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

/**
 * Carrega a massa comum numa empresa de teste nova (as lojas, os produtos, o cliente, um caixa ativado por loja, a
 * sessão aberta pela fixture e as vendas de 10/11/2026). `tokenAdmin` é o do `admin` da empresa.
 */
export async function carregarMassaVendas(
  amb: Ambiente,
  emp: EmpresaTeste,
  tokenAdmin: string,
): Promise<MassaVendas> {
  const banco = emp.nomeBanco;
  const centro = await criarLoja(banco, 1, 'Loja Centro');
  const bairro = await criarLoja(banco, 2, 'Loja Bairro');
  const treino = await criarLoja(banco, 9, 'Loja Treino');
  await consultar(banco, 'update lojas set treino = true where id = $1', [treino]);
  const [{ id: operador }] = (await consultar<{ id: string }>(
    banco,
    "select id from usuarios where login = 'admin'",
  )) as [{ id: string }];
  const forma = async (tipo: string) =>
    (
      (await consultar<{ id: string }>(
        banco,
        'select id from formas_pagamento where tipo_forma = $1 and excluido_em is null order by ordem limit 1',
        [tipo],
      )) as [{ id: string }]
    )[0].id;
  const formas = {
    dinheiro: await forma('dinheiro'),
    pix: await forma('pix'),
    debito: await forma('cartao_debito'),
  };
  const post = (url: string, corpo: Payload) =>
    amb.http().post(url).set('Authorization', `Bearer ${tokenAdmin}`).send(corpo);
  const unidades = (
    await amb.http().get('/api/referencias/unidades').set('Authorization', `Bearer ${tokenAdmin}`)
  ).body as Array<{ id: string; sigla: string }>;
  const un = unidades.find((u) => u.sigla === 'UN')!.id;
  const produto = async (corpo: Payload): Promise<ProdutoMassa> => {
    const r = await post('/api/produtos', { unidadeId: un, ...corpo });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { id: r.body.id as string, codigo: Number(r.body.codigo), nome: corpo.nome as string };
  };
  const lata = await produto({ nome: 'Lata 350 ml', precoVenda: '5', precoCusto: '3' });
  const fardo = await produto({
    nome: 'Fardo 12 latas',
    precoVenda: '60',
    precoAtacado: '55',
    precoCusto: '40',
  });
  const gelo = await produto({ nome: 'Gelo 5 kg', precoVenda: '10', precoCusto: '4' });
  const rc = await post('/api/pessoas', {
    nome: 'Cliente Teste',
    tipo: 'PF',
    cpfCnpj: '12345678909',
    categorias: ['cliente'],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  const cliente = { id: rc.body.id as string, codigo: Number(rc.body.codigo) };

  let numeroCaixa = 0;
  async function novoPonto(loja: string, codigoLoja: number): Promise<PontoMassa> {
    const numero = ++numeroCaixa;
    const [{ id: caixa }] = (await consultar<{ id: string }>(
      banco,
      'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
      [loja, numero, `Caixa ${String(numero).padStart(2, '0')}`],
    )) as [{ id: string }];
    const g = await post('/api/terminais/ativacoes', {
      lojaId: loja,
      caixaId: caixa,
      descricao: 'PC do balcão',
      validadeHoras: 24,
    });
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
    const sessao = uuidv7();
    return {
      loja,
      codigoLoja,
      caixa,
      numero,
      terminal: r.body.terminal_id,
      token: r.body.token,
      seq: 0,
      venda: 0,
      sessao,
      // Os ids das fixtures → os deste ambiente; os demais ganham um novo na primeira vez.
      ids: {
        '01a18752-3782-7bda-ad3c-2d6d1a3d1fa7': loja,
        '01a18752-c8a9-7970-9641-9f828b9d2434': caixa,
        '01a18751-a521-7238-b924-56de3eb13b90': r.body.terminal_id,
        '01a18755-98a1-7472-96da-1dac72ff5d2a': sessao,
        '01a18754-76cb-7b74-b2e7-06298fadc1a6': operador,
        '01a18755-09d1-76b6-8b81-48f6b38a088c': operador,
        '01a1875e-a2ca-7299-9d65-a441d58842de': formas.dinheiro,
        '01a1875f-3243-7ab8-b5a2-40ae5af30553': formas.pix,
      },
    };
  }

  /** A fixture com os ids do ponto, as horas na data fixa da massa e o número do caixa do ponto. */
  function daFixture(p: PontoMassa, nome: string, hora: string): Payload {
    const texto = fixture(nome)
      .replace(
        /01a18[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
        (id) => (p.ids[id] ??= uuidv7()),
      )
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, hora)
      .replace(/"dia_operacional": "\d{4}-\d{2}-\d{2}"/g, `"dia_operacional": "${DIA_MASSA}"`)
      .replace(/"numero_caixa": 2/g, `"numero_caixa": ${p.numero}`);
    // Nenhum id da fixture sobrou: procura o id inteiro (o trecho "01a18" pode aparecer por acaso no meio de um id
    // sorteado pelo uuidv7, e o primeiro bloco do id novo é a hora de agora, nunca 01a18…).
    expect(texto).not.toMatch(/01a18[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    return JSON.parse(texto) as Payload;
  }

  function evento(p: PontoMassa, tipo: keyof typeof CONTRATOS_EVENTOS, payload: Payload) {
    const contrato = CONTRATOS_EVENTOS[tipo];
    return {
      evento_id: uuidv7(),
      sequencia: ++p.seq,
      tipo,
      versao_schema: 1,
      agregado_tipo: contrato.agregadoTipo,
      agregado_id: (contrato.agregadoId as (x: unknown) => string)(payload),
      dependencias: tipo.startsWith('venda.')
        ? [{ agregado_tipo: 'sessao_caixa', agregado_id: p.sessao }]
        : [],
      ocorrido_em: new Date().toISOString(),
      relogio_confiavel: true,
      usuario_id: operador,
      contexto: { loja_id: p.loja, caixa_id: p.caixa, numero_caixa: p.numero, versao_app: '1.0.0' },
      payload,
      payload_sha256: createHash('sha256').update(jcs(payload), 'utf8').digest('hex'),
    };
  }

  async function aplicar(p: PontoMassa, tipo: keyof typeof CONTRATOS_EVENTOS, payload: Payload) {
    const r = await amb
      .http()
      .post('/sync/push')
      .set(cabecalhos(p.token))
      .send({
        lote_id: uuidv7(),
        terminal_id: p.terminal,
        enviado_em: new Date().toISOString(),
        eventos: [evento(p, tipo, payload)],
      });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    respostaPushSchema.parse(r.body);
    expect(r.body.resultados[0], `${tipo}: ${JSON.stringify(r.body.resultados[0])}`).toMatchObject({
      status: 'aplicado',
    });
  }

  function venda(p: PontoMassa, d: DadosVenda): { payload: Payload; venda: VendaMassa } {
    const id = uuidv7();
    const numero = ++p.venda;
    const numeroExibicao = `L${String(p.codigoLoja).padStart(2, '0')}-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`;
    const itens = d.itens.map((it, n) => {
      const bruto = Number(it.preco) * it.quantidade;
      const liquido = bruto - Number(it.descontoRateado ?? 0) + Number(it.acrescimoRateado ?? 0);
      return {
        id: uuidv7(),
        venda_id: id,
        sequencia: n + 1,
        produto_id: it.produto.id,
        descricao: it.produto.nome.toUpperCase(),
        unidade: 'UN',
        quantidade: `${it.quantidade}.000`,
        preco_tabela: `${it.preco}00`,
        preco_unitario: `${it.preco}00`,
        origem_preco: it.origemPreco ?? 'varejo',
        valor_bruto: dinheiro2(bruto),
        desconto_rateado: it.descontoRateado ?? '0.00',
        acrescimo_rateado: it.acrescimoRateado ?? '0.00',
        valor_liquido: dinheiro2(liquido),
        incluido_em: d.finalizadaEm,
        componentes_estoque: [],
        ...(it.extra ?? {}),
      };
    });
    const subtotal = d.itens.reduce((t, it) => t + Number(it.preco) * it.quantidade, 0);
    const total = subtotal - Number(d.descontoTotal ?? 0) + Number(d.acrescimoTotal ?? 0);
    const troco = d.pagamentos.filter((pg) => !pg.status).reduce((t, pg) => t + Number(pg.troco ?? 0), 0);
    const pagamentos = d.pagamentos.map((pg, n) => ({
      id: uuidv7(),
      venda_id: id,
      sequencia: n + 1,
      forma_pagamento_id: pg.forma,
      descricao_forma: DESCRICAO_FORMA[pg.tipo],
      meio_pagamento_fiscal: MEIO_FISCAL[pg.tipo],
      tipo_forma: pg.tipo,
      valor: pg.valor,
      ...(pg.troco ? { valor_recebido: pg.valorRecebido, troco: pg.troco } : {}),
      ...(pg.taxaPct ? { taxa_pct: pg.taxaPct } : {}),
      ...(pg.status ? { status: pg.status } : {}),
      lanca_quitada: pg.tipo === 'dinheiro' || pg.tipo === 'consumo_interno',
    }));
    const payload: Payload = {
      vendas: {
        id,
        numero,
        numero_exibicao: numeroExibicao,
        loja_id: p.loja,
        caixa_id: p.caixa,
        numero_caixa: p.numero,
        terminal_id: p.terminal,
        sessao_caixa_id: p.sessao,
        tipo: 'pdv',
        status: 'finalizada',
        dia_operacional: d.dia,
        operador_id: operador,
        cliente_id: d.clienteId ?? null,
        qtd_itens: d.itens.length,
        subtotal_bruto: dinheiro2(subtotal),
        desconto_total: d.descontoTotal ?? '0.00',
        ...(d.descontoTotal ? { desconto_total_origem: 'operador' } : {}),
        acrescimo_total: d.acrescimoTotal ?? '0.00',
        total: dinheiro2(total),
        troco: dinheiro2(troco),
        iniciada_em: d.finalizadaEm,
        finalizada_em: d.finalizadaEm,
      },
      itens_venda: itens,
      pagamentos_venda: pagamentos,
      vasilhames: [],
    };
    return { payload, venda: { id, numeroExibicao, pagamentos: pagamentos.map((pg) => pg.id) } };
  }

  const pontos = {
    centro: await novoPonto(centro, 1),
    bairro: await novoPonto(bairro, 2),
    treino: await novoPonto(treino, 9),
  };
  for (const p of Object.values(pontos))
    await aplicar(p, 'caixa.aberto', daFixture(p, 'caixa.aberto.payload.json', '2026-11-10T11:00:00.000Z'));

  const gravar = async (p: PontoMassa, d: DadosVenda) => {
    const v = venda(p, d);
    await aplicar(p, 'venda.finalizada', v.payload);
    return v.venda;
  };
  const c = pontos.centro;
  // Horas de Brasília (UTC−3): 14:00 = 17:00Z.
  const v1 = await gravar(c, {
    dia: DIA_MASSA,
    finalizadaEm: '2026-11-10T17:00:00.000Z',
    itens: [{ produto: lata, quantidade: 2, preco: '5.00' }],
    pagamentos: [
      { forma: formas.dinheiro, tipo: 'dinheiro', valor: '10.00', valorRecebido: '20.00', troco: '10.00' },
    ],
  });
  const v2 = await gravar(c, {
    dia: DIA_MASSA,
    finalizadaEm: '2026-11-10T18:00:00.000Z',
    clienteId: cliente.id,
    itens: [
      { produto: fardo, quantidade: 1, preco: '55.00', origemPreco: 'atacado', descontoRateado: '5.00' },
    ],
    descontoTotal: '5.00',
    pagamentos: [{ forma: formas.pix, tipo: 'pix', valor: '50.00' }],
  });
  const v3 = await gravar(c, {
    dia: DIA_MASSA,
    finalizadaEm: '2026-11-10T21:30:00.000Z',
    clienteId: cliente.id,
    itens: [{ produto: lata, quantidade: 3, preco: '5.00', acrescimoRateado: '1.00' }],
    acrescimoTotal: '1.00',
    pagamentos: [{ forma: formas.debito, tipo: 'cartao_debito', valor: '16.00', taxaPct: '1.9900' }],
  });
  const v4 = await gravar(c, {
    dia: DIA_MASSA,
    finalizadaEm: '2026-11-10T23:00:00.000Z',
    itens: [{ produto: fardo, quantidade: 1, preco: '60.00' }],
    pagamentos: [{ forma: formas.dinheiro, tipo: 'dinheiro', valor: '60.00' }],
  });
  await aplicar(c, 'venda.cancelada', {
    vendas: {
      id: v4.id,
      status: 'cancelada',
      cancelada_em: '2026-11-10T23:10:00.000Z',
      cancelada_por_id: operador,
      cancelamento_autorizado_por_id: operador,
      motivo_cancelamento: 'Cliente desistiu da compra',
      cancelamento_origem: 'pdv',
    },
    sessao_caixa_cancelamento_id: c.sessao,
    pagamentos_venda: [{ id: v4.pagamentos[0], status: 'estornado', estorno: 'dinheiro_nao_devolvido' }],
    movimentos_caixa: [],
    transacoes_tef: [],
  });
  // 02:30 de 11/11 em Brasília = 05:30Z: o dia operacional ainda é 10/11 (corte 05:00, D7).
  const v5 = await gravar(c, {
    dia: DIA_MASSA,
    finalizadaEm: '2026-11-11T05:30:00.000Z',
    itens: [{ produto: gelo, quantidade: 1, preco: '10.00' }],
    pagamentos: [{ forma: formas.dinheiro, tipo: 'dinheiro', valor: '10.00' }],
  });
  const vendaBairro = await gravar(pontos.bairro, {
    dia: DIA_MASSA,
    finalizadaEm: '2026-11-10T17:30:00.000Z',
    itens: [{ produto: lata, quantidade: 1, preco: '5.00' }],
    pagamentos: [{ forma: formas.dinheiro, tipo: 'dinheiro', valor: '5.00' }],
  });
  const vendaTreino = await gravar(pontos.treino, {
    dia: DIA_MASSA,
    finalizadaEm: '2026-11-10T17:45:00.000Z',
    itens: [{ produto: gelo, quantidade: 1, preco: '10.00' }],
    pagamentos: [{ forma: formas.dinheiro, tipo: 'dinheiro', valor: '10.00' }],
  });

  return {
    operador,
    lojas: { centro, bairro, treino },
    pontos,
    produtos: { lata, fardo, gelo },
    cliente,
    formas,
    vendas: { v1, v2, v3, v4, v5 },
    vendaBairro,
    vendaTreino,
    aplicar,
    venda,
    novoPonto,
  };
}

/** O dia dos dados extras (REL-B2 em diante): fora de 10/11, para não mudar os números da massa comum. */
export const DIA_EXTRAS = '2026-11-12';

/**
 * Os números de 12/11/2026 da Loja Centro (os dados extras, `carregarExtrasVendas`), conferidos à mão: o combo (18,00,
 * custo 10,00), o brinde de custo zero (2,00), a lata sem custo gravado (5,00, fora do custo e do lucro) e o fardo pago
 * em duas formas (60,00 = 40,00 em dinheiro + 20,00 no PIX, custo 40,00).
 */
export const ESPERADO_CENTRO_12_11 = {
  quantidade: 4,
  subtotal: '85.00',
  total: '85.00',
  /** Só das vendas com custo gravado: 10 + 0 + 40. */
  custo: '50.00',
  /** (18 − 10) + (2 − 0) + (60 − 40). */
  lucro: '30.00',
  /** 30 ÷ 80 (o total das vendas com custo) × 100. */
  lucroPct: '37.50',
  /** 30 ÷ 50 × 100. */
  markupPct: '60.00',
  semCusto: 1,
  custoZero: 1,
} as const;

export interface ExtrasVendas {
  /** O "Combo churrasco" (tipo kit): 2 latas + 1 gelo por R$ 18,00. */
  combo: ProdutoMassa;
  /** O "Brinde chaveiro": R$ 2,00, custo zero (o caso real do produto sem custo cadastrado e sem baixa). */
  brinde: ProdutoMassa;
  vendas: {
    /** O combo às 05:30 de 12/11 (hora de Brasília), dinheiro; custo 10,00. */
    combo: VendaMassa;
    /** O brinde às 06:30, PIX; custo 0,00. */
    custoZero: VendaMassa;
    /** 1 lata às 12:00, dinheiro; o `custo_total` apagado depois (o caso defensivo da venda sem custo gravado). */
    semCusto: VendaMassa;
    /** 1 fardo às 13:00, 40,00 em dinheiro + 20,00 no PIX; custo 40,00. */
    mista: VendaMassa;
  };
}

/**
 * Os dados extras dos relatórios de venda (REL-B2 em diante; a regra dos dados extras da massa): na Loja Centro, em
 * **12/11/2026**, a venda de um combo (o combo nunca é linha própria: os componentes vêm com o `kit_produto_id`), a de
 * um produto de custo zero, uma venda paga em duas formas e uma venda sem custo gravado — a única exceção ao "só pelo push": o `update vendas set
 * custo_total = null` (o `tg_vendas_imutavel` permite essa coluna). As horas (05:30 e 06:30) servem à ordem do agrupado
 * por Hora com o corte de 05:00 e de 06:00.
 */
export async function carregarExtrasVendas(
  amb: Ambiente,
  emp: EmpresaTeste,
  tokenAdmin: string,
  m: MassaVendas,
): Promise<ExtrasVendas> {
  const banco = emp.nomeBanco;
  const auth = { Authorization: `Bearer ${tokenAdmin}` };
  const unidades = (await amb.http().get('/api/referencias/unidades').set(auth)).body as Array<{
    id: string;
    sigla: string;
  }>;
  const un = unidades.find((u) => u.sigla === 'UN')!.id;
  const produto = async (corpo: Payload): Promise<ProdutoMassa> => {
    const r = await amb
      .http()
      .post('/api/produtos')
      .set(auth)
      .send({ unidadeId: un, ...corpo });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { id: r.body.id as string, codigo: Number(r.body.codigo), nome: corpo.nome as string };
  };
  const { lata, gelo } = m.produtos;
  const combo = await produto({
    nome: 'Combo churrasco',
    tipo: 'kit',
    precoVenda: '18',
    componentes: [
      { tipo: 'kit', componenteId: lata.id, quantidade: '2' },
      { tipo: 'kit', componenteId: gelo.id, quantidade: '1' },
    ],
  });
  const brinde = await produto({ nome: 'Brinde chaveiro', precoVenda: '2', precoCusto: '0' });
  const posicoes = await consultar<{ id: string; componente_id: string }>(
    banco,
    "select id, componente_id from produtos_componentes where produto_id = $1 and tipo = 'kit'",
    [combo.id],
  );
  const posicao = (produtoId: string) => posicoes.find((x) => x.componente_id === produtoId)!.id;
  const grupo = uuidv7();
  const doCombo = (componente: string): Payload => ({
    origem_preco: 'kit_rateio',
    kit_grupo_id: grupo,
    kit_produto_id: combo.id,
    kit_descricao: 'COMBO CHURRASCO',
    kit_quantidade: '1.000',
    kit_preco_unitario: '18.0000',
    kit_componente_id: posicao(componente),
  });
  const c = m.pontos.centro;
  const gravar = async (d: DadosVenda, p = c) => {
    const v = m.venda(p, d);
    await m.aplicar(p, 'venda.finalizada', v.payload);
    return v.venda;
  };
  // Horas de Brasília (UTC−3): 05:30 = 08:30Z.
  const vendaCombo = await gravar({
    dia: DIA_EXTRAS,
    finalizadaEm: '2026-11-12T08:30:00.000Z',
    itens: [
      { produto: lata, quantidade: 2, preco: '4.00', extra: doCombo(lata.id) },
      { produto: gelo, quantidade: 1, preco: '10.00', extra: doCombo(gelo.id) },
    ],
    pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '18.00' }],
  });
  const custoZero = await gravar({
    dia: DIA_EXTRAS,
    finalizadaEm: '2026-11-12T09:30:00.000Z',
    itens: [{ produto: brinde, quantidade: 1, preco: '2.00' }],
    pagamentos: [{ forma: m.formas.pix, tipo: 'pix', valor: '2.00' }],
  });
  const semCusto = await gravar({
    dia: DIA_EXTRAS,
    finalizadaEm: '2026-11-12T15:00:00.000Z',
    itens: [{ produto: lata, quantidade: 1, preco: '5.00' }],
    pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '5.00' }],
  });
  const mista = await gravar({
    dia: DIA_EXTRAS,
    finalizadaEm: '2026-11-12T16:00:00.000Z',
    itens: [{ produto: m.produtos.fardo, quantidade: 1, preco: '60.00' }],
    pagamentos: [
      { forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '40.00' },
      { forma: m.formas.pix, tipo: 'pix', valor: '20.00' },
    ],
  });
  // A única exceção ao "só pelo push" (escrita à parte): o caso defensivo da venda sem custo gravado.
  await consultar(banco, 'update vendas set custo_total = null where id = $1', [semCusto.id]);
  const custos = await consultar<{ id: string; custo: string | null }>(
    banco,
    'select id, custo_total::text as custo from vendas where id = any($1::uuid[])',
    [[vendaCombo.id, custoZero.id, semCusto.id, mista.id]],
  );
  expect(Object.fromEntries(custos.map((r) => [r.id, r.custo]))).toEqual({
    [vendaCombo.id]: '10.00',
    [custoZero.id]: '0.00',
    [semCusto.id]: null,
    [mista.id]: '40.00',
  });
  return { combo, brinde, vendas: { combo: vendaCombo, custoZero, semCusto, mista } };
}

/** O dia dos dados extras dos relatórios por produto (REL-B3 em diante): fora de 10/11 e de 12/11. */
export const DIA_PRODUTOS = '2026-11-13';

export interface ExtrasProdutos {
  /** A marca da long neck. */
  marca: { id: string };
  /** O departamento "Bebidas Rel" e a filha "Cervejas Rel" (a long neck está só na filha). */
  categorias: { pai: string; filha: string };
  /** "Cerveja long neck" (R$ 7,00, custo 4,50), na marca e na subcategoria; vendida em 13/11. */
  longNeck: ProdutoMassa;
  /** "Copo descartável": inativo, nunca vendido (fora dos não vendidos). */
  inativo: ProdutoMassa;
  /** "Malte (insumo)": matéria-prima ativa, nunca vendida (fora dos não vendidos). */
  insumo: ProdutoMassa;
  /** 2 long necks (14,00) às 15:00 de 13/11 na Loja Centro, dinheiro; custo 9,00. */
  venda: VendaMassa;
}

/**
 * Os dados extras dos relatórios por produto (REL-B3 em diante; a regra dos dados extras da massa): uma marca, um
 * departamento com uma subcategoria, a "Cerveja long neck" nela (vendida em **13/11/2026** na Loja Centro), um produto
 * inativo e uma matéria-prima, nunca vendidos. Não mudam os números de 10/11 nem os de 12/11.
 */
export async function carregarExtrasProdutos(
  amb: Ambiente,
  tokenAdmin: string,
  m: MassaVendas,
): Promise<ExtrasProdutos> {
  const auth = { Authorization: `Bearer ${tokenAdmin}` };
  const post = async (url: string, corpo: Payload) => {
    const r = await amb.http().post(url).set(auth).send(corpo);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as Record<string, unknown>;
  };
  const unidades = (await amb.http().get('/api/referencias/unidades').set(auth)).body as Array<{
    id: string;
    sigla: string;
  }>;
  const un = unidades.find((u) => u.sigla === 'UN')!.id;
  const produto = async (corpo: Payload): Promise<ProdutoMassa> => {
    const b = await post('/api/produtos', { unidadeId: un, ...corpo });
    return { id: b.id as string, codigo: Number(b.codigo), nome: corpo.nome as string };
  };
  const marca = { id: (await post('/api/marcas', { descricao: 'MARCA REL TESTE' })).id as string };
  const pai = (await post('/api/categorias', { nome: 'BEBIDAS REL' })).id as string;
  const filha = (await post('/api/categorias', { nome: 'CERVEJAS REL', categoriaPaiId: pai })).id as string;
  const longNeck = await produto({
    nome: 'Cerveja long neck',
    precoVenda: '7',
    precoCusto: '4.5',
    marcaId: marca.id,
    categorias: [filha],
    categoriaPrincipalId: filha,
  });
  const inativo = await produto({
    nome: 'Copo descartável',
    precoVenda: '1',
    precoCusto: '0.2',
    ativo: false,
  });
  const insumo = await produto({
    nome: 'Malte (insumo)',
    tipo: 'materia_prima',
    precoVenda: '0',
    precoCusto: '8',
  });
  const c = m.pontos.centro;
  const v = m.venda(c, {
    dia: DIA_PRODUTOS,
    // 15:00 de Brasília.
    finalizadaEm: '2026-11-13T18:00:00.000Z',
    itens: [{ produto: longNeck, quantidade: 2, preco: '7.00' }],
    pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '14.00' }],
  });
  await m.aplicar(c, 'venda.finalizada', v.payload);
  return { marca, categorias: { pai, filha }, longNeck, inativo, insumo, venda: v.venda };
}

/** O dia dos dados extras do caixa (REL-B4 em diante): fora de 10/11, 12/11 e 13/11. */
export const DIA_CAIXA = '2026-11-14';

/**
 * Os totais dos fechamentos de 14/11/2026 da Loja Centro (`carregarExtrasCaixa`), conferidos à mão: a falta de 5,00
 * (500,00 → 495,00), a sobra de 2,00 na troca de turno (300,00 → 302,00) e o fechamento sem diferença no total com −5,00
 * no dinheiro e +5,00 no PIX (150,00 → 150,00); mais a sessão aberta, sem fechamento.
 */
export const ESPERADO_CAIXA_CENTRO_14_11 = {
  sessoes: 3,
  /** 500 + 300 + 150. */
  calculado: '950.00',
  /** 495 + 302 + 150. */
  digitado: '947.00',
  /** |−5| + |+2| + |0|. */
  diferencaAbsoluta: '7.00',
  /** (5 + 0) + 2 + (5 + 5): as formas não se compensam. */
  diferencaFormas: '17.00',
  /** −5 + 2 + 0. */
  saldo: '-3.00',
  sessoesSemFechamento: 1,
} as const;

export interface SessaoMassa {
  id: string;
  fechamentoId: string | null;
}

export interface ExtrasCaixa {
  /** "Operadora Caixa" (perfil Operador de caixa, Loja Centro e Loja Bairro): abre a troca de turno e a aberta. */
  operadora: string;
  pontos: { centro: PontoMassa; bairro: PontoMassa; treino: PontoMassa };
  sessoes: {
    /** Fechamento da Loja Centro: calculado 500,00 (dinheiro 300,00 + PIX 200,00), digitado 495,00 (falta 5,00). */
    falta: SessaoMassa;
    /** Troca de turno (Zera caixa "Não") da operadora: calculado 300,00 em dinheiro, digitado 302,00 (sobra 2,00). */
    sobra: SessaoMassa;
    /**
     * Fechamento: dinheiro 100,00 → 95,00 e PIX 50,00 → 55,00; o total (150,00) sem diferença. Aberta pelo operador da
     * massa e fechada pela operadora (o "Fechado por" diferente do Operador).
     */
    formas: SessaoMassa;
    /** Aberta pela operadora, sem fechamento (só na nota). */
    aberta: SessaoMassa;
    /** Fechamento da Loja Bairro: calculado 100,00, digitado 99,00 (falta 1,00). */
    bairro: SessaoMassa;
    /** Loja Bairro, aberta pela operadora e fechada pela nuvem (revogação do terminal) sem o fechamento: só na nota. */
    forcada: SessaoMassa;
    /** Fechamento da loja de treino: 50,00 → 50,00 (fora por padrão). */
    treino: SessaoMassa;
  };
}

/** Uma forma do fechamento: a forma, o calculado pelo caixa e o digitado pelo operador. */
type FormaCaixa = { forma: 'dinheiro' | 'pix'; calculado: string; digitado: string };

const somar = (valores: string[]) => valores.reduce((t, v) => t + Number(v), 0).toFixed(2);

/**
 * Os dados extras do caixa (REL-B4 em diante; a regra dos dados extras da massa): em **14/11/2026**, num caixa novo de
 * cada loja (o terminal da massa comum continua com a sessão de 10/11 aberta), as sessões abertas e fechadas pelos
 * eventos `caixa.aberto` e `caixa.fechado` (o push real), sem venda, mais uma da Loja Bairro fechada pela nuvem (direto
 * no banco, como a revogação do terminal): os números de 10/11 a 13/11 não mudam.
 */
export async function carregarExtrasCaixa(emp: EmpresaTeste, m: MassaVendas): Promise<ExtrasCaixa> {
  const operadora = await criarUsuario(emp.nomeBanco, {
    login: 'operadoracaixa',
    nome: 'Operadora Caixa',
    perfil: 'operador_caixa',
    lojas: [m.lojas.centro, m.lojas.bairro],
  });
  const pontos = {
    centro: await m.novoPonto(m.lojas.centro, 1),
    bairro: await m.novoPonto(m.lojas.bairro, 2),
    treino: await m.novoPonto(m.lojas.treino, 9),
  };
  const formaId = { dinheiro: m.formas.dinheiro, pix: m.formas.pix };
  const descricao = { dinheiro: 'Dinheiro', pix: 'PIX' };

  async function abrir(p: PontoMassa, operador: string, abertaEm: string): Promise<string> {
    const id = uuidv7();
    await m.aplicar(p, 'caixa.aberto', {
      sessoes_caixa: {
        id,
        loja_id: p.loja,
        caixa_id: p.caixa,
        numero_caixa: p.numero,
        terminal_id: p.terminal,
        operador_id: operador,
        status: 'aberta',
        dia_operacional: DIA_CAIXA,
        aberta_em: abertaEm,
        abertura_automatica: false,
        fundo_troco: '0.00',
        sessao_anterior_id: null,
        valor_recebido_anterior: null,
        diferenca_recebimento: null,
        fechada_em: null,
      },
      movimentos_caixa: [],
      contagem_cedulas: null,
    });
    return id;
  }

  async function fechar(
    p: PontoMassa,
    sessao: string,
    d: { tipo: 'fechamento' | 'troca_turno'; anterior: string; em: string; formas: FormaCaixa[] },
  ): Promise<SessaoMassa> {
    const fechamentoId = uuidv7();
    const digitado = somar(d.formas.map((f) => f.digitado));
    await m.aplicar(p, 'caixa.fechado', {
      sessoes_caixa: { id: sessao, status: 'fechada', fechada_em: d.em },
      fechamentos_caixa: {
        id: fechamentoId,
        sessao_caixa_id: sessao,
        loja_id: p.loja,
        caixa_id: p.caixa,
        terminal_id: p.terminal,
        numero_caixa: p.numero,
        tipo: d.tipo,
        zera_caixa: d.tipo === 'fechamento',
        usuario_anterior_id: d.anterior,
        usuario_subsequente_id: null,
        valor_caixa: d.tipo === 'troca_turno' ? digitado : '0.00',
        total_calculado: somar(d.formas.map((f) => f.calculado)),
        total_digitado: digitado,
        justificativa: null,
        recontagem: false,
        fechamento_cego: true,
        ocorrido_em: d.em,
        dia_operacional: DIA_CAIXA,
        resumo: { ultima_sequencia_evento: p.seq + 1 },
      },
      fechamentos_caixa_formas: d.formas.map((f) => ({
        id: uuidv7(),
        fechamento_id: fechamentoId,
        forma_pagamento_id: formaId[f.forma],
        descricao_forma: descricao[f.forma],
        tipo_forma: f.forma,
        valor_calculado: f.calculado,
        valor_digitado: f.digitado,
        quantidade_pagamentos: 1,
        preenchido_automatico: false,
        valor_primeira_contagem: null,
      })),
      movimentos_caixa: [],
    });
    return { id: sessao, fechamentoId };
  }

  const c = pontos.centro;
  // Horas de Brasília (UTC−3): 08:00 = 11:00Z.
  const falta = await fechar(c, await abrir(c, m.operador, '2026-11-14T11:00:00.000Z'), {
    tipo: 'fechamento',
    anterior: m.operador,
    em: '2026-11-14T15:00:00.000Z',
    formas: [
      { forma: 'dinheiro', calculado: '300.00', digitado: '295.00' },
      { forma: 'pix', calculado: '200.00', digitado: '200.00' },
    ],
  });
  const sobra = await fechar(c, await abrir(c, operadora, '2026-11-14T15:05:00.000Z'), {
    tipo: 'troca_turno',
    anterior: operadora,
    em: '2026-11-14T18:00:00.000Z',
    formas: [{ forma: 'dinheiro', calculado: '300.00', digitado: '302.00' }],
  });
  // Aberta pelo operador da massa e fechada pela operadora (quem estava no caixa no fechamento): o "Fechado por"
  // (`usuario_anterior_id`) difere do Operador (quem abriu a sessão).
  const formas = await fechar(c, await abrir(c, m.operador, '2026-11-14T18:05:00.000Z'), {
    tipo: 'fechamento',
    anterior: operadora,
    em: '2026-11-14T23:00:00.000Z',
    formas: [
      { forma: 'dinheiro', calculado: '100.00', digitado: '95.00' },
      { forma: 'pix', calculado: '50.00', digitado: '55.00' },
    ],
  });
  const aberta = { id: await abrir(c, operadora, '2026-11-14T23:30:00.000Z'), fechamentoId: null };
  const b = pontos.bairro;
  const bairro = await fechar(b, await abrir(b, m.operador, '2026-11-14T12:00:00.000Z'), {
    tipo: 'fechamento',
    anterior: m.operador,
    em: '2026-11-14T20:00:00.000Z',
    formas: [{ forma: 'dinheiro', calculado: '100.00', digitado: '99.00' }],
  });
  // Aberta pela operadora depois do fechamento e fechada pela nuvem sem o `caixa.fechado`, como a revogação do
  // terminal grava (`terminais/revogacao.ts`: `status = 'fechada'` com o `fechamento_forcado`): fora dos fechamentos,
  // só na nota.
  const forcada = { id: await abrir(b, operadora, '2026-11-14T21:00:00.000Z'), fechamentoId: null };
  await consultar(
    emp.nomeBanco,
    `update sessoes_caixa set status = 'fechada', fechada_em = '2026-11-14T22:00:00.000Z',
            fechamento_forcado = true, fechamento_forcado_motivo = 'revogacao_terminal'
      where id = $1`,
    [forcada.id],
  );
  const t = pontos.treino;
  const treino = await fechar(t, await abrir(t, m.operador, '2026-11-14T12:00:00.000Z'), {
    tipo: 'fechamento',
    anterior: m.operador,
    em: '2026-11-14T20:00:00.000Z',
    formas: [{ forma: 'dinheiro', calculado: '50.00', digitado: '50.00' }],
  });
  return { operadora, pontos, sessoes: { falta, sobra, formas, aberta, bairro, forcada, treino } };
}

/** O dia dos dados extras dos movimentos de caixa (REL-B5 em diante): fora de 10/11 a 14/11. */
export const DIA_MOVIMENTOS = '2026-11-15';

/**
 * Os quadros da Sangria/Reforço de 15/11/2026 da Loja Centro (`carregarExtrasMovimentos`), conferidos à mão (REL-Q4
 * ★(A): a abertura é reforço e a sangria do fechamento é sangria; o estorno de venda fica fora).
 */
export const ESPERADO_MOVIMENTOS_CENTRO_15_11 = {
  /** 100 + 50 + 200 (a do fechamento); a de 30,00 cancelada fora. */
  sangrias: { quantidade: 3, valor: '350.00' },
  /** 150 (o fundo de troco da abertura) + 20. */
  reforcos: { quantidade: 2, valor: '170.00' },
  /** A sangria de 30,00. */
  cancelados: { quantidade: 1, valor: '30.00' },
} as const;

export interface ExtrasMovimentos {
  /** "Gerente Movimentos" (perfil Gerente, Loja Centro): quem retira a sangria de 100,00 (pelo usuário). */
  gerente: string;
  pontos: { centro: PontoMassa; bairro: PontoMassa; treino: PontoMassa };
  movimentos: {
    /** O fundo de troco da abertura (08:00): 150,00. */
    abertura: string;
    /** Reforço de 20,00 (09:00), entregue por "ENTREGADOR TESTE" (nome digitado), com a observação. */
    reforco: string;
    /** Sangria de 100,00 (10:00), retirada pelo gerente (usuário), "Depósito banco", malote "Malote 0001". */
    sangria100: string;
    /** Sangria de 50,00 (11:00), retirada por "MALOTEIRO TESTE" (nome digitado). */
    sangria50: string;
    /** Sangria de 30,00 (12:00), cancelada às 12:05 ("Valor digitado errado"). */
    sangriaCancelada: string;
    /** O estorno da venda cancelada (dinheiro devolvido), 10,00: não é sangria nem reforço (fora). */
    estorno: string;
    /** A sangria do fechamento, 200,00, às **02:30 de 16/11** (dia operacional 15/11, o da sessão). */
    sangriaFechamento: string;
    /** Sangria de 40,00 na Loja Bairro. */
    sangriaBairro: string;
    /** Reforço de 15,00 na loja de treino (fora por padrão). */
    reforcoTreino: string;
  };
}

/**
 * Os dados extras dos movimentos de caixa (REL-B5 em diante; a regra dos dados extras da massa): em **15/11/2026**, num
 * caixa novo de cada loja, pelo push real (`caixa.aberto` com o fundo de troco, `caixa.reforco`, `caixa.sangria`,
 * `caixa.movimento_cancelado`, a venda cancelada com o dinheiro devolvido — o `estorno_venda` — e o `caixa.fechado` com a
 * sangria do fechamento): os números de 10/11 a 14/11 não mudam.
 */
export async function carregarExtrasMovimentos(emp: EmpresaTeste, m: MassaVendas): Promise<ExtrasMovimentos> {
  const gerente = await criarUsuario(emp.nomeBanco, {
    login: 'gerentemovimentos',
    nome: 'Gerente Movimentos',
    perfil: 'gerente',
    lojas: [m.lojas.centro],
  });
  const pontos = {
    centro: await m.novoPonto(m.lojas.centro, 1),
    bairro: await m.novoPonto(m.lojas.bairro, 2),
    treino: await m.novoPonto(m.lojas.treino, 9),
  };

  /** Uma linha de `movimentos_caixa` do ponto (na sessão dele). */
  const movimento = (
    p: PontoMassa,
    tipo: string,
    valor: string,
    em: string,
    extra: Payload = {},
  ): Payload & { id: string } => ({
    id: uuidv7(),
    sessao_caixa_id: p.sessao,
    loja_id: p.loja,
    caixa_id: p.caixa,
    numero_caixa: p.numero,
    terminal_id: p.terminal,
    tipo,
    forma_pagamento_id: null,
    valor,
    operador_id: m.operador,
    quem_retira_usuario_id: null,
    quem_retira_nome: null,
    observacao: null,
    inf_adicionais: null,
    ocorrido_em: em,
    autorizado_por_id: null,
    troca_id: null,
    cancelado: false,
    ...extra,
  });

  /** Abre a sessão do ponto (`p.sessao`, a das vendas dele) com o fundo de troco (0,00 = sem o movimento). */
  async function abrir(p: PontoMassa, fundo: string, em: string): Promise<string | null> {
    const abertura = fundo === '0.00' ? null : movimento(p, 'abertura', fundo, em);
    await m.aplicar(p, 'caixa.aberto', {
      sessoes_caixa: {
        id: p.sessao,
        loja_id: p.loja,
        caixa_id: p.caixa,
        numero_caixa: p.numero,
        terminal_id: p.terminal,
        operador_id: m.operador,
        status: 'aberta',
        dia_operacional: DIA_MOVIMENTOS,
        aberta_em: em,
        abertura_automatica: false,
        fundo_troco: fundo,
        sessao_anterior_id: null,
        valor_recebido_anterior: null,
        diferenca_recebimento: null,
        fechada_em: null,
      },
      movimentos_caixa: abertura ? [abertura] : [],
      contagem_cedulas: null,
    });
    return abertura?.id ?? null;
  }

  async function avulso(
    p: PontoMassa,
    tipo: 'reforco' | 'sangria',
    valor: string,
    em: string,
    extra: Payload,
  ): Promise<string> {
    const linha = movimento(p, tipo, valor, em, extra);
    await m.aplicar(p, tipo === 'reforco' ? 'caixa.reforco' : 'caixa.sangria', {
      movimentos_caixa: linha,
      dinheiro_estimado_antes: null,
      contagem_cedulas: null,
    });
    return linha.id;
  }

  const c = pontos.centro;
  // Horas de Brasília (UTC−3): 08:00 = 11:00Z.
  const abertura = (await abrir(c, '150.00', '2026-11-15T11:00:00.000Z'))!;
  const reforco = await avulso(c, 'reforco', '20.00', '2026-11-15T12:00:00.000Z', {
    quem_retira_nome: 'ENTREGADOR TESTE',
    observacao: 'Troco em moedas',
  });
  const sangria100 = await avulso(c, 'sangria', '100.00', '2026-11-15T13:00:00.000Z', {
    quem_retira_usuario_id: gerente,
    observacao: 'Depósito banco',
    inf_adicionais: 'Malote 0001',
  });
  const sangria50 = await avulso(c, 'sangria', '50.00', '2026-11-15T14:00:00.000Z', {
    quem_retira_nome: 'MALOTEIRO TESTE',
  });
  const sangriaCancelada = await avulso(c, 'sangria', '30.00', '2026-11-15T15:00:00.000Z', {
    quem_retira_nome: 'MALOTEIRO TESTE',
  });
  await m.aplicar(c, 'caixa.movimento_cancelado', {
    movimentos_caixa: {
      id: sangriaCancelada,
      cancelado: true,
      cancelado_em: '2026-11-15T15:05:00.000Z',
      cancelado_por_id: m.operador,
      autorizado_cancelamento_por_id: null,
      motivo_cancelamento: 'Valor digitado errado',
    },
  });
  // A venda cancelada com o dinheiro devolvido: o `estorno_venda` sai da gaveta, mas não é sangria (fica fora).
  const v = m.venda(c, {
    dia: DIA_MOVIMENTOS,
    finalizadaEm: '2026-11-15T16:00:00.000Z',
    itens: [{ produto: m.produtos.gelo, quantidade: 1, preco: '10.00' }],
    pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '10.00' }],
  });
  await m.aplicar(c, 'venda.finalizada', v.payload);
  const estorno = movimento(c, 'estorno_venda', '10.00', '2026-11-15T16:10:00.000Z', {
    forma_pagamento_id: m.formas.dinheiro,
    observacao: `Estorno da venda ${v.venda.numeroExibicao}`,
  });
  await m.aplicar(c, 'venda.cancelada', {
    vendas: {
      id: v.venda.id,
      status: 'cancelada',
      cancelada_em: '2026-11-15T16:10:00.000Z',
      cancelada_por_id: m.operador,
      cancelamento_autorizado_por_id: m.operador,
      motivo_cancelamento: 'Cliente desistiu da compra',
      cancelamento_origem: 'pdv',
    },
    sessao_caixa_cancelamento_id: c.sessao,
    pagamentos_venda: [{ id: v.venda.pagamentos[0], status: 'estornado', estorno: 'dinheiro_devolvido' }],
    movimentos_caixa: [estorno],
    transacoes_tef: [],
  });
  // O fechamento às 02:30 de 16/11 (05:30Z): o dia operacional da sessão continua 15/11.
  const fechamentoEm = '2026-11-16T05:30:00.000Z';
  const sangriaFechamento = movimento(c, 'sangria_fechamento', '200.00', fechamentoEm, {
    quem_retira_usuario_id: m.operador,
    observacao: 'Fechamento',
  });
  const fechamentoId = uuidv7();
  await m.aplicar(c, 'caixa.fechado', {
    sessoes_caixa: { id: c.sessao, status: 'fechada', fechada_em: fechamentoEm },
    fechamentos_caixa: {
      id: fechamentoId,
      sessao_caixa_id: c.sessao,
      loja_id: c.loja,
      caixa_id: c.caixa,
      terminal_id: c.terminal,
      numero_caixa: c.numero,
      tipo: 'fechamento',
      zera_caixa: true,
      usuario_anterior_id: m.operador,
      usuario_subsequente_id: null,
      valor_caixa: '0.00',
      // 150 + 20 − 100 − 50 + 10 − 10 (a sangria cancelada não conta) = 20,00 na gaveta antes da sangria do fechamento.
      total_calculado: '20.00',
      total_digitado: '20.00',
      justificativa: null,
      recontagem: false,
      fechamento_cego: true,
      ocorrido_em: fechamentoEm,
      dia_operacional: DIA_MOVIMENTOS,
      resumo: { ultima_sequencia_evento: c.seq + 1 },
    },
    fechamentos_caixa_formas: [
      {
        id: uuidv7(),
        fechamento_id: fechamentoId,
        forma_pagamento_id: m.formas.dinheiro,
        descricao_forma: 'Dinheiro',
        tipo_forma: 'dinheiro',
        valor_calculado: '20.00',
        valor_digitado: '20.00',
        quantidade_pagamentos: 1,
        preenchido_automatico: false,
        valor_primeira_contagem: null,
      },
    ],
    movimentos_caixa: [sangriaFechamento],
  });

  const b = pontos.bairro;
  await abrir(b, '0.00', '2026-11-15T12:00:00.000Z');
  const sangriaBairro = await avulso(b, 'sangria', '40.00', '2026-11-15T18:00:00.000Z', {
    quem_retira_nome: 'MALOTEIRO TESTE',
  });
  const t = pontos.treino;
  await abrir(t, '0.00', '2026-11-15T12:00:00.000Z');
  const reforcoTreino = await avulso(t, 'reforco', '15.00', '2026-11-15T13:00:00.000Z', {
    quem_retira_nome: 'ENTREGADOR TESTE',
  });

  return {
    gerente,
    pontos,
    movimentos: {
      abertura,
      reforco,
      sangria100,
      sangria50,
      sangriaCancelada,
      estorno: estorno.id,
      sangriaFechamento: sangriaFechamento.id,
      sangriaBairro,
      reforcoTreino,
    },
  };
}

/** O dia dos dados extras das formas de pagamento (REL-B6 em diante): fora de 10/11 a 15/11. */
export const DIA_FORMAS = '2026-11-16';

/**
 * Os números de 16/11/2026 da Loja Centro (os dados extras das formas, `carregarExtrasFormas`), conferidos à mão: o
 * fardo de 60,00 em dinheiro (o PIX de 60,00 recusado antes fica fora) e duas latas de 1,00 no débito a 2,5% (a taxa de
 * cada pagamento, 0,025, arredonda para 0,03: 0,06 pagamento a pagamento, onde a soma antes de arredondar daria 0,05).
 */
export const ESPERADO_FORMAS_CENTRO_16_11 = {
  dinheiro: { quantidade: 1, total: '60.00', taxa: '0.00' },
  debito: { quantidade: 2, total: '2.00', taxa: '0.06', liquido: '1.94', ticket: '1.00' },
  totalGeral: { quantidade: 3, total: '62.00', taxa: '0.06', liquido: '61.94', ticket: '20.67' },
} as const;

export interface ExtrasFormas {
  vendas: {
    /** 1 fardo às 10:00 de 16/11: um PIX de 60,00 **cancelado** (a tentativa recusada) e 60,00 em dinheiro aprovado. */
    pixRecusado: VendaMassa;
    /** 1 lata a 1,00 às 11:00, débito a 2,5%. */
    debito1: VendaMassa;
    /** 1 lata a 1,00 às 11:30, débito a 2,5%. */
    debito2: VendaMassa;
  };
}

/**
 * Os dados extras das formas de pagamento (REL-B6 em diante; a regra dos dados extras da massa): na Loja Centro, em
 * **16/11/2026**, uma venda finalizada com uma linha de pagamento **não aprovada** (o PIX cancelado antes do dinheiro:
 * o push confere só os aprovados × total e aceita) e duas vendas no débito com a taxa de 2,5%, para a taxa estimada
 * arredondada pagamento a pagamento. Não mudam os números dos outros dias.
 */
export async function carregarExtrasFormas(emp: EmpresaTeste, m: MassaVendas): Promise<ExtrasFormas> {
  const c = m.pontos.centro;
  const gravar = async (d: DadosVenda, p = c) => {
    const v = m.venda(p, d);
    await m.aplicar(p, 'venda.finalizada', v.payload);
    return v.venda;
  };
  // Horas de Brasília (UTC−3): 10:00 = 13:00Z.
  const pixRecusado = await gravar({
    dia: DIA_FORMAS,
    finalizadaEm: '2026-11-16T13:00:00.000Z',
    itens: [{ produto: m.produtos.fardo, quantidade: 1, preco: '60.00' }],
    pagamentos: [
      { forma: m.formas.pix, tipo: 'pix', valor: '60.00', status: 'cancelado' },
      { forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '60.00' },
    ],
  });
  const debito = (finalizadaEm: string) =>
    gravar({
      dia: DIA_FORMAS,
      finalizadaEm,
      itens: [{ produto: m.produtos.lata, quantidade: 1, preco: '1.00' }],
      pagamentos: [{ forma: m.formas.debito, tipo: 'cartao_debito', valor: '1.00', taxaPct: '2.5000' }],
    });
  const debito1 = await debito('2026-11-16T14:00:00.000Z');
  const debito2 = await debito('2026-11-16T14:30:00.000Z');
  // O PIX recusado ficou gravado como cancelado na venda finalizada (o caso do `PAGAMENTO_CONTA` sozinho).
  const status = await consultar<{ status: string; tipo: string }>(
    emp.nomeBanco,
    'select status, tipo_forma as tipo from pagamentos_venda where venda_id = $1 order by sequencia',
    [pixRecusado.id],
  );
  expect(status).toEqual([
    { status: 'cancelado', tipo: 'pix' },
    { status: 'aprovado', tipo: 'dinheiro' },
  ]);
  return { vendas: { pixRecusado, debito1, debito2 } };
}

/** O dia de 2025 da Evolução (REL-B7): o mesmo 10/11 da massa comum, um ano antes. */
export const DIA_EVOLUCAO_ANO_ANTERIOR = '2025-11-10';
/** O 29/02 do ano bissexto da Evolução (REL-B7). */
export const DIA_EVOLUCAO_BISSEXTO = '2024-02-29';
/** O 31/12 da Evolução (REL-B7): da semana 1 de 2026 (29/12/2025 a 04/01/2026), a ponta de dezembro por semana. */
export const DIA_EVOLUCAO_REVEILLON = '2025-12-31';

export interface ExtrasEvolucao {
  vendas: {
    /** 7 Gelos = 70,00 às 14:00 de 10/11/2025 (hora de Brasília), na Loja Centro; dinheiro. */
    anoAnterior: VendaMassa;
    /** 1 Lata = 5,00 às 12:00 de 29/02/2024, na Loja Centro; dinheiro. */
    bissexto: VendaMassa;
    /** 4 Gelos = 40,00 às 20:00 de 31/12/2025, na Loja Bairro; dinheiro. */
    reveillon: VendaMassa;
  };
}

/**
 * Os dados extras da Evolução de vendas (REL-B7; a regra dos dados extras da massa): na Loja Centro, uma venda de
 * **70,00 em 10/11/2025** (o mesmo dia da massa comum, um ano antes: 70,00 × 86,00, variação 22,86) e uma de **5,00 em
 * 29/02/2024** (a linha do 29/02 no ano inteiro de 2024 × 2025), e, na Loja Bairro, uma de **40,00 em 31/12/2025** (o
 * Réveillon na semana 1 de 2026, por semana em dezembro), pelo push real no caixa da massa (o terminal aceita a venda
 * de um dia operacional antigo na sessão aberta). Ficam em outros anos (e a de 31/12 fora da Loja Centro): não mudam
 * os números de 2026 nem os da Loja Centro.
 *
 * O push grava a auditoria da venda no mês de `finalizada_em`, e a tabela `auditoria` é particionada por mês (MD 3.1.7)
 * com as partições de 3 meses antes até 12 depois do provisionamento: as dos três meses antigos são criadas antes,
 * como a tarefa mensal `db:particoes` faria (a estrutura do banco de teste, não dado de venda).
 */
export async function carregarExtrasEvolucao(emp: EmpresaTeste, m: MassaVendas): Promise<ExtrasEvolucao> {
  for (const [nome, de, ate] of [
    ['auditoria_2024_02', '2024-02-01', '2024-03-01'],
    ['auditoria_2025_11', '2025-11-01', '2025-12-01'],
    ['auditoria_2025_12', '2025-12-01', '2026-01-01'],
  ] as const) {
    const [{ existe }] = (await consultar<{ existe: boolean }>(
      emp.nomeBanco,
      'select to_regclass($1) is not null as existe',
      [nome],
    )) as [{ existe: boolean }];
    if (!existe)
      await consultar(
        emp.nomeBanco,
        `create table ${nome} partition of auditoria for values from ('${de} 00:00:00+00') to ('${ate} 00:00:00+00')`,
      );
  }
  const c = m.pontos.centro;
  const gravar = async (d: DadosVenda, p = c) => {
    const v = m.venda(p, d);
    await m.aplicar(p, 'venda.finalizada', v.payload);
    return v.venda;
  };
  // Horas de Brasília (UTC−3): 14:00 = 17:00Z.
  const anoAnterior = await gravar({
    dia: DIA_EVOLUCAO_ANO_ANTERIOR,
    finalizadaEm: '2025-11-10T17:00:00.000Z',
    itens: [{ produto: m.produtos.gelo, quantidade: 7, preco: '10.00' }],
    pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '70.00' }],
  });
  const bissexto = await gravar({
    dia: DIA_EVOLUCAO_BISSEXTO,
    finalizadaEm: '2024-02-29T15:00:00.000Z',
    itens: [{ produto: m.produtos.lata, quantidade: 1, preco: '5.00' }],
    pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '5.00' }],
  });
  const reveillon = await gravar(
    {
      dia: DIA_EVOLUCAO_REVEILLON,
      finalizadaEm: '2025-12-31T23:00:00.000Z',
      itens: [{ produto: m.produtos.gelo, quantidade: 4, preco: '10.00' }],
      pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '40.00' }],
    },
    m.pontos.bairro,
  );
  return { vendas: { anoAnterior, bissexto, reveillon } };
}

/** O dia dos dados extras dos Produtos x Clientes (REL-B8): fora dos dias dos outros blocos. */
export const DIA_CLIENTES = '2026-11-17';

/**
 * As linhas de 17/11/2026 da Loja Centro nos Produtos x Clientes (`carregarExtrasClientes`), conferidas à mão, na ordem
 * do relatório: a cliente "Ana Cliente Rel" primeiro (o nome), a venda mais recente primeiro (a das 02:30 de 18/11 no
 * dia 17/11), o item na sequência; o cadastro rápido mesclado aparece como o "Cliente Teste"; a venda só com o CPF da
 * nota e a cancelada fora.
 */
export const ESPERADO_CLIENTES_CENTRO_17_11 = {
  linhas: 5,
  clientes: 2,
  vendas: 4,
  /** 5 + 10 (Ana) + 5 + 8 + 10 (Cliente Teste). */
  valor: '38.00',
  /** Sem troca no dia (F3-B50A). */
  devolvido: '0.00',
} as const;

export interface ExtrasClientes {
  /** A segunda cliente cadastrada, "Ana Cliente Rel" (vem antes do "Cliente Teste" na ordem do nome). */
  ana: { id: string; codigo: number };
  /** O id do cadastro rápido do caixa mesclado no "Cliente Teste" (`pessoas_aliases`). */
  alias: string;
  vendas: {
    /** O "Combo churrasco" (2 latas a 4,00 + 1 gelo 10,00 = 18,00) do Cliente Teste às 10:00, na Loja Centro. */
    combo: VendaMassa;
    /** 1 Gelo (10,00) da Ana às 11:00, na Loja Centro. */
    gelo: VendaMassa;
    /** 1 Lata (5,00) só com o CPF e o nome digitados na nota, sem cadastro, às 12:00, na Loja Centro: fora. */
    soNota: VendaMassa;
    /** 1 Lata (5,00) com o id do cadastro rápido mesclado (o alias do Cliente Teste) às 13:00, na Loja Centro. */
    mesclado: VendaMassa;
    /** 1 Gelo (10,00) do Cliente Teste às 14:00, na Loja Centro, **cancelada**: fora. */
    cancelada: VendaMassa;
    /** 1 Lata (5,00) da Ana às **02:30 de 18/11** (hora de Brasília), dia operacional 17/11, na Loja Centro. */
    madrugada: VendaMassa;
    /** 1 Lata (5,00) do Cliente Teste às 13:30, na Loja Bairro. */
    bairro: VendaMassa;
    /** 1 Gelo (10,00) do Cliente Teste às 15:00, na loja de treino. */
    treino: VendaMassa;
  };
}

/**
 * Os dados extras dos Produtos x Clientes (REL-B8; a regra dos dados extras da massa): em **17/11/2026**, pelo push
 * real, as vendas da tabela de `ExtrasClientes` — a cliente "Ana Cliente Rel" (cadastrada pela API), o combo do REL-B2
 * (`carregarExtrasVendas`) vendido para o Cliente Teste, a venda só com o CPF de teste e o nome na nota, a do cadastro
 * rápido mesclado (o `pessoas_aliases` gravado à parte, como a mescla da MD 3.5.2 faria; o push resolve o definitivo),
 * a cancelada, a da madrugada, a da Loja Bairro e a da loja de treino. Não mudam os números dos outros dias.
 */
export async function carregarExtrasClientes(
  amb: Ambiente,
  emp: EmpresaTeste,
  tokenAdmin: string,
  m: MassaVendas,
  combo: ProdutoMassa,
): Promise<ExtrasClientes> {
  const banco = emp.nomeBanco;
  const ra = await amb
    .http()
    .post('/api/pessoas')
    .set({ Authorization: `Bearer ${tokenAdmin}` })
    .send({ nome: 'Ana Cliente Rel', tipo: 'PF', categorias: ['cliente'] });
  expect(ra.status, JSON.stringify(ra.body)).toBe(201);
  const ana = { id: ra.body.id as string, codigo: Number(ra.body.codigo) };
  const alias = uuidv7();
  await consultar(
    banco,
    "insert into pessoas_aliases (alias_id, pessoa_id, motivo) values ($1, $2, 'mesclada_cpf')",
    [alias, m.cliente.id],
  );
  const posicoes = await consultar<{ id: string; componente_id: string }>(
    banco,
    "select id, componente_id from produtos_componentes where produto_id = $1 and tipo = 'kit'",
    [combo.id],
  );
  const grupo = uuidv7();
  const doCombo = (componente: string): Payload => ({
    origem_preco: 'kit_rateio',
    kit_grupo_id: grupo,
    kit_produto_id: combo.id,
    kit_descricao: 'COMBO CHURRASCO',
    kit_quantidade: '1.000',
    kit_preco_unitario: '18.0000',
    kit_componente_id: posicoes.find((x) => x.componente_id === componente)!.id,
  });
  const { lata, gelo } = m.produtos;
  const c = m.pontos.centro;
  const dinheiro = (valor: string): PagamentoMassa => ({ forma: m.formas.dinheiro, tipo: 'dinheiro', valor });
  const gravar = async (d: DadosVenda, p = c, nota?: { cpf: string; nome: string }) => {
    const v = m.venda(p, d);
    if (nota) Object.assign(v.payload.vendas as Payload, { cpf_cnpj_nota: nota.cpf, nome_nota: nota.nome });
    await m.aplicar(p, 'venda.finalizada', v.payload);
    return v.venda;
  };
  // Horas de Brasília (UTC−3): 10:00 = 13:00Z.
  const vendaCombo = await gravar({
    dia: DIA_CLIENTES,
    finalizadaEm: '2026-11-17T13:00:00.000Z',
    clienteId: m.cliente.id,
    itens: [
      { produto: lata, quantidade: 2, preco: '4.00', extra: doCombo(lata.id) },
      { produto: gelo, quantidade: 1, preco: '10.00', extra: doCombo(gelo.id) },
    ],
    pagamentos: [dinheiro('18.00')],
  });
  const vendaGelo = await gravar({
    dia: DIA_CLIENTES,
    finalizadaEm: '2026-11-17T14:00:00.000Z',
    clienteId: ana.id,
    itens: [{ produto: gelo, quantidade: 1, preco: '10.00' }],
    pagamentos: [dinheiro('10.00')],
  });
  const soNota = await gravar(
    {
      dia: DIA_CLIENTES,
      finalizadaEm: '2026-11-17T15:00:00.000Z',
      itens: [{ produto: lata, quantidade: 1, preco: '5.00' }],
      pagamentos: [dinheiro('5.00')],
    },
    c,
    { cpf: '52998224725', nome: 'CONSUMIDOR DA NOTA' },
  );
  const mesclado = await gravar({
    dia: DIA_CLIENTES,
    finalizadaEm: '2026-11-17T16:00:00.000Z',
    clienteId: alias,
    itens: [{ produto: lata, quantidade: 1, preco: '5.00' }],
    pagamentos: [dinheiro('5.00')],
  });
  const cancelada = await gravar({
    dia: DIA_CLIENTES,
    finalizadaEm: '2026-11-17T17:00:00.000Z',
    clienteId: m.cliente.id,
    itens: [{ produto: gelo, quantidade: 1, preco: '10.00' }],
    pagamentos: [dinheiro('10.00')],
  });
  await m.aplicar(c, 'venda.cancelada', {
    vendas: {
      id: cancelada.id,
      status: 'cancelada',
      cancelada_em: '2026-11-17T17:10:00.000Z',
      cancelada_por_id: m.operador,
      cancelamento_autorizado_por_id: m.operador,
      motivo_cancelamento: 'Cliente desistiu da compra',
      cancelamento_origem: 'pdv',
    },
    sessao_caixa_cancelamento_id: c.sessao,
    pagamentos_venda: [
      { id: cancelada.pagamentos[0], status: 'estornado', estorno: 'dinheiro_nao_devolvido' },
    ],
    movimentos_caixa: [],
    transacoes_tef: [],
  });
  // 02:30 de 18/11 em Brasília = 05:30Z: o dia operacional ainda é 17/11 (corte 05:00, D7).
  const madrugada = await gravar({
    dia: DIA_CLIENTES,
    finalizadaEm: '2026-11-18T05:30:00.000Z',
    clienteId: ana.id,
    itens: [{ produto: lata, quantidade: 1, preco: '5.00' }],
    pagamentos: [dinheiro('5.00')],
  });
  const bairro = await gravar(
    {
      dia: DIA_CLIENTES,
      finalizadaEm: '2026-11-17T16:30:00.000Z',
      clienteId: m.cliente.id,
      itens: [{ produto: lata, quantidade: 1, preco: '5.00' }],
      pagamentos: [dinheiro('5.00')],
    },
    m.pontos.bairro,
  );
  const treino = await gravar(
    {
      dia: DIA_CLIENTES,
      finalizadaEm: '2026-11-17T18:00:00.000Z',
      clienteId: m.cliente.id,
      itens: [{ produto: gelo, quantidade: 1, preco: '10.00' }],
      pagamentos: [dinheiro('10.00')],
    },
    m.pontos.treino,
  );
  // O push gravou o definitivo no lugar do alias, e a venda só com a nota ficou sem cliente.
  const clientes = await consultar<{ id: string; cliente_id: string | null; cpf: string | null }>(
    banco,
    'select id, cliente_id, cpf_cnpj_nota as cpf from vendas where id = any($1::uuid[])',
    [[mesclado.id, soNota.id]],
  );
  expect(Object.fromEntries(clientes.map((r) => [r.id, [r.cliente_id, r.cpf]]))).toEqual({
    [mesclado.id]: [m.cliente.id, null],
    [soNota.id]: [null, '52998224725'],
  });
  return {
    ana,
    alias,
    vendas: {
      combo: vendaCombo,
      gelo: vendaGelo,
      soNota,
      mesclado,
      cancelada,
      madrugada,
      bairro,
      treino,
    },
  };
}

/** O dia dos dados extras da Curva ABC (REL-B10): fora de 10/11 a 17/11. */
export const DIA_CURVA_ABC = '2026-11-19';

export interface ExtrasCurvaAbc {
  /** "Carvão kg" (unidade **KG**, R$ 4,00 o kg, custo 6,00 o kg): vendido abaixo do custo (lucro −4,00). */
  carvao: ProdutoMassa;
  /** Uma venda às 15:00 de 19/11 na Loja Centro, dinheiro 85,00: Fardo, 3 Latas, 2 kg de Carvão e o Brinde. */
  venda: VendaMassa;
}

/**
 * Os dados extras da Curva ABC (REL-B10; a regra dos dados extras da massa): em **19/11/2026**, na Loja Centro, pelo
 * push real, uma venda com o Fardo (60,00, custo 40,00), 3 Latas (15,00, custo 9,00), 2 kg do "Carvão kg" (8,00, custo
 * 12,00: o lucro negativo, que fica em C e fora da base) e o Brinde de custo zero do REL-B2 (2,00, `carregarExtrasVendas`).
 * O Carvão é o único produto em **KG** da massa (a curva por quantidade é feita dentro de cada unidade). O item leva a
 * unidade `UN` do payload da massa; o relatório usa a unidade do cadastro. Não mudam os números dos outros dias.
 */
export async function carregarExtrasCurvaAbc(
  amb: Ambiente,
  tokenAdmin: string,
  m: MassaVendas,
  brinde: ProdutoMassa,
): Promise<ExtrasCurvaAbc> {
  const auth = { Authorization: `Bearer ${tokenAdmin}` };
  const unidades = (await amb.http().get('/api/referencias/unidades').set(auth)).body as Array<{
    id: string;
    sigla: string;
  }>;
  const kg = unidades.find((u) => u.sigla === 'KG')!.id;
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(auth)
    .send({ nome: 'Carvão kg', unidadeId: kg, precoVenda: '4', precoCusto: '6' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const carvao = { id: r.body.id as string, codigo: Number(r.body.codigo), nome: 'Carvão kg' };
  const c = m.pontos.centro;
  const v = m.venda(c, {
    dia: DIA_CURVA_ABC,
    // 15:00 de Brasília.
    finalizadaEm: '2026-11-19T18:00:00.000Z',
    itens: [
      { produto: m.produtos.fardo, quantidade: 1, preco: '60.00' },
      { produto: m.produtos.lata, quantidade: 3, preco: '5.00' },
      { produto: carvao, quantidade: 2, preco: '4.00' },
      { produto: brinde, quantidade: 1, preco: '2.00' },
    ],
    pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '85.00' }],
  });
  await m.aplicar(c, 'venda.finalizada', v.payload);
  return { carvao, venda: v.venda };
}

export const DIA_TROCAS = '2026-11-21';
/** O dia das trocas da Loja Bairro (a de dois itens e a da venda que ainda não chegou), fora das contas de 21/11. */
export const DIA_TROCAS_BAIRRO = '2026-11-23';

export interface ExtrasTrocas {
  /** O caixa novo da Loja Centro, com a sessão de 21/11 (as vendas e as trocas do dia). */
  ponto: PontoMassa;
  /** O caixa novo da Loja Bairro, com a sessão de 23/11 (a VB e as trocas T8 e T9). */
  pontoBairro: PontoMassa;
  /** O usuário vendedor da VB (o vendedor da venda de origem da T8). */
  vendedor: string;
  /** A venda que a T9 cita e que a nuvem ainda não recebeu (de outro terminal, F3-B44). */
  vendaNaoSincronizadaId: string;
  /** "Caipirinha" (o produzido, R$ 15,00) e o insumo "Limão" (custo 1,50; 2 por caipirinha). */
  caipirinha: ProdutoMassa;
  limao: ProdutoMassa;
  vendas: {
    vt1: VendaMassa;
    vt2: VendaMassa;
    vt3: VendaMassa;
    vt4: VendaMassa;
    vt5: VendaMassa;
    vb: VendaMassa;
  };
  /** O id e o código de cada troca (o código é o da nuvem, `trocas.codigo`). */
  trocas: Record<
    't1' | 't2' | 't3' | 't4' | 't5' | 't6' | 't7' | 't8' | 't9' | 'erp' | 'treino',
    { id: string; codigo: number }
  >;
}

/** Um item da troca: o item da venda de origem (sem ele, a troca sem venda de origem, D92) ou o produto. */
interface ItemTrocaMassa {
  origem?: { id: string; produto_id: string };
  produto?: string;
  quantidade: string;
  valor: string;
  destino?: 'estoque' | 'avaria';
}

/**
 * Os dados extras das trocas nos relatórios de venda (F3-B50A; D221; a regra dos dados extras da massa): em
 * **21/11/2026**, na Loja Centro, num caixa novo com a sessão do dia 21/11, pelo push real (`troca.registrada` v1):
 *
 * - **as vendas do dia** (dinheiro): VT1 4 Latas 20,00 (Cliente Teste; custo 12,00), VT2 1 Gelo 10,00 (custo 4,00), VT3
 *   2 Latas 10,00 (custo 6,00), VT4 1 Caipirinha 15,00 (o produzido: a ficha baixa 2 Limões, custo 3,00; Cliente Teste)
 *   e VT5 2 Latas 10,00 (a venda nova da troca imediata; custo 6,00; o pagamento com o vale é do F3-B42, e aqui o
 *   dinheiro basta: os relatórios não leem a forma da venda nova). Σ 65,00 em 5 vendas;
 * - **as trocas** (Σ devolvido 100,00 nas registradas): T1 **parcial** (1 Lata da VT1, 5,00, vale-troca; entra no
 *   estoque a 3,00); T2 **total com avaria** (o Gelo da VT2, 10,00, dinheiro; entra na avaria a 4,00); T3 **feita num
 *   dia posterior ao da venda** (o Fardo da V2 de 10/11, 50,00, vale-troca; entra a 40,00), às 06:30 de 22/11, ainda
 *   na sessão de 21/11: conta em 21/11 (o dia da sessão, não o do corte); T4 **de produzido** (a Caipirinha da VT4,
 *   15,00, vale-troca; os insumos não voltam: custo devolvido zero); T5 **sem venda de origem** (1 Gelo, 10,00,
 *   dinheiro, com o Cliente Teste na troca; entra pelo custo médio); T6 **cancelada** (1 Lata da VT1, 5,00: fora de
 *   tudo; o cancelamento pela nuvem não existe ainda, e a linha muda por SQL, como os outros dados que só um fluxo
 *   futuro grava); T7 **troca imediata** (as 2 Latas da VT3, 10,00, vale usado na VT5; entram a 6,00);
 * - **a troca feita no ERP** (origem `erp`, sem sessão; gravada por SQL: a tela de troca do ERP não existe ainda), na
 *   Loja Bairro, da venda da Loja Bairro de 10/11 (1 Lata, 5,00, dinheiro), às 04:30 de 22/11: pelo corte das 05:00,
 *   conta em **21/11** (o dia operacional de `ocorrida_em`). Sem entrada no estoque (custo devolvido zero);
 * - **a troca do ERP na loja de treino** (a mesma gravação por SQL), do Gelo da venda de treino de 10/11 (10,00), às
 *   12:00 de 21/11: fora por padrão, como a venda de treino.
 *
 * Em **23/11** (`DIA_TROCAS_BAIRRO`), na Loja Bairro, num caixa novo com a sessão do dia, pelo push real:
 * - **VB:** 1 Lata 5,00 + 1 Gelo 10,00 = 15,00 (dinheiro; custo 3,00 + 4,00), com o vendedor (`vendedor`) no cabeçalho;
 * - **T8, a troca com dois itens** (a Lata e o Gelo da VB, 15,00, vale-troca; entram a 3,00 e a 4,00, cada um no seu
 *   item): o custo da entrada casa por item, e com o filtro de produto entra a troca inteira;
 * - **T9, a troca de uma venda que a nuvem ainda não recebeu** (`vendaNaoSincronizadaId`, de outro terminal: a troca
 *   tem origem, `sem_venda_origem` falso; 1 Lata, 5,00, vale-troca; entra pelo custo médio, F3-B44).
 *
 * Não mudam os números dos outros dias (o dia da V2, 10/11, continua o de antes da troca) nem os de 21/11 da Loja
 * Centro e da Loja Bairro.
 */
export async function carregarExtrasTrocas(
  amb: Ambiente,
  emp: EmpresaTeste,
  tokenAdmin: string,
  m: MassaVendas,
): Promise<ExtrasTrocas> {
  const banco = emp.nomeBanco;
  const auth = { Authorization: `Bearer ${tokenAdmin}` };
  const unidades = (await amb.http().get('/api/referencias/unidades').set(auth)).body as Array<{
    id: string;
    sigla: string;
  }>;
  const un = unidades.find((u) => u.sigla === 'UN')!.id;
  const produto = async (nome: string, precoVenda: string, precoCusto: string): Promise<ProdutoMassa> => {
    const r = await amb
      .http()
      .post('/api/produtos')
      .set(auth)
      .send({ nome, unidadeId: un, precoVenda, precoCusto });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { id: r.body.id as string, codigo: Number(r.body.codigo), nome };
  };
  const caipirinha = await produto('Caipirinha', '15', '0');
  const limao = await produto('Limão', '1', '1.5');

  const p = await m.novoPonto(m.lojas.centro, 1);
  await m.aplicar(p, 'caixa.aberto', {
    sessoes_caixa: {
      id: p.sessao,
      loja_id: p.loja,
      caixa_id: p.caixa,
      numero_caixa: p.numero,
      terminal_id: p.terminal,
      operador_id: m.operador,
      status: 'aberta',
      dia_operacional: DIA_TROCAS,
      aberta_em: '2026-11-21T11:00:00.000Z',
      abertura_automatica: false,
      fundo_troco: '0.00',
      sessao_anterior_id: null,
      valor_recebido_anterior: null,
      diferenca_recebimento: null,
      fechada_em: null,
    },
    movimentos_caixa: [],
    contagem_cedulas: null,
  });

  const { lata, gelo, fardo } = m.produtos;
  type ItemPayload = { id: string; produto_id: string };
  const gravarNo = async (
    pt: PontoMassa,
    dia: string,
    finalizadaEm: string,
    itens: ItemMassa[],
    valor: string,
    clienteId?: string,
    vendedorId?: string,
  ) => {
    const v = m.venda(pt, {
      dia,
      finalizadaEm,
      itens,
      clienteId: clienteId ?? null,
      pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor }],
    });
    if (vendedorId) (v.payload.vendas as Payload).vendedor_id = vendedorId;
    await m.aplicar(pt, 'venda.finalizada', v.payload);
    return { venda: v.venda, itens: v.payload.itens_venda as ItemPayload[] };
  };
  const gravar = (finalizadaEm: string, itens: ItemMassa[], valor: string, clienteId?: string) =>
    gravarNo(p, DIA_TROCAS, finalizadaEm, itens, valor, clienteId);

  let vale = 0;
  const trocas = {} as ExtrasTrocas['trocas'];
  const trocar = (
    nome: keyof ExtrasTrocas['trocas'],
    vendaOrigemId: string | null,
    itens: ItemTrocaMassa[],
    resolucao: 'vale_troca' | 'troca_imediata' | 'dinheiro',
    ocorrida: string,
    clienteId: string | null = null,
  ) => trocarNo(p, nome, vendaOrigemId, itens, resolucao, ocorrida, clienteId);
  async function trocarNo(
    pt: PontoMassa,
    nome: keyof ExtrasTrocas['trocas'],
    vendaOrigemId: string | null,
    itens: ItemTrocaMassa[],
    resolucao: 'vale_troca' | 'troca_imediata' | 'dinheiro',
    ocorrida: string,
    clienteId: string | null = null,
  ) {
    const id = uuidv7();
    const total = itens.reduce((t, i) => t + Number(i.valor), 0).toFixed(2);
    const comVale = resolucao !== 'dinheiro';
    const valeId = comVale ? uuidv7() : null;
    const movimentoCaixaId = comVale ? null : uuidv7();
    const linha = { loja_id: pt.loja, caixa_id: pt.caixa, numero_caixa: pt.numero, terminal_id: pt.terminal };
    await m.aplicar(pt, 'troca.registrada', {
      trocas: {
        id,
        ...linha,
        sessao_caixa_id: pt.sessao,
        venda_origem_id: vendaOrigemId,
        sem_venda_origem: vendaOrigemId === null,
        cliente_id: clienteId,
        operador_id: m.operador,
        autorizado_por_id: m.operador,
        motivo: 'Embalagem danificada',
        resolucao,
        valor_total: total,
        vale_id: valeId,
        venda_nova_id: null,
        movimento_caixa_id: movimentoCaixaId,
        documento_fiscal_id: null,
        ocorrida_em: ocorrida,
        status: 'registrada',
      },
      itens_troca: itens.map((i, n) => ({
        id: uuidv7(),
        troca_id: id,
        sequencia: n + 1,
        item_venda_origem_id: i.origem?.id ?? null,
        produto_id: i.origem?.produto_id ?? i.produto!,
        variacao_id: null,
        lote_id: null,
        quantidade: i.quantidade,
        valor_unitario: (Number(i.valor) / Number(i.quantidade)).toFixed(4),
        valor_total: i.valor,
        destino: i.destino ?? 'estoque',
        motivo: null,
      })),
      vales: comVale
        ? [
            {
              id: valeId,
              codigo: montarCodigoVale(pt.codigoLoja, pt.numero, ++vale),
              tipo: 'vale_troca',
              pessoa_id: null,
              loja_emissao_id: pt.loja,
              terminal_emissao_id: pt.terminal,
              valor_original: total,
              saldo: total,
              validade: '2027-02-19',
              status: 'ativo',
              origem_tipo: 'troca',
              origem_id: id,
              conferencia_hash: null,
              emitido_em: ocorrida,
              emitido_por_id: m.operador,
            },
          ]
        : [],
      movimentos_vale: comVale
        ? [
            {
              id: uuidv7(),
              vale_id: valeId,
              tipo: 'emissao',
              valor: total,
              venda_id: null,
              pagamento_venda_id: null,
              troca_id: id,
              terminal_id: pt.terminal,
              usuario_id: m.operador,
              ocorrido_em: ocorrida,
            },
          ]
        : [],
      movimentos_caixa: comVale
        ? []
        : [
            {
              id: movimentoCaixaId,
              sessao_caixa_id: pt.sessao,
              ...linha,
              tipo: 'devolucao_troca',
              forma_pagamento_id: null,
              valor: total,
              operador_id: m.operador,
              quem_retira_usuario_id: null,
              quem_retira_nome: null,
              observacao: 'Devolução da troca',
              inf_adicionais: null,
              ocorrido_em: ocorrida,
              autorizado_por_id: m.operador,
              troca_id: id,
            },
          ],
    });
    const [{ codigo }] = (await consultar<{ codigo: number }>(
      banco,
      'select codigo from trocas where id = $1',
      [id],
    )) as [{ codigo: number }];
    trocas[nome] = { id, codigo: Number(codigo) };
  }

  // Horas de Brasília (UTC−3).
  const vt1 = await gravar(
    '2026-11-21T17:00:00.000Z',
    [{ produto: lata, quantidade: 4, preco: '5.00' }],
    '20.00',
    m.cliente.id,
  );
  const vt2 = await gravar(
    '2026-11-21T18:00:00.000Z',
    [{ produto: gelo, quantidade: 1, preco: '10.00' }],
    '10.00',
  );
  const vt3 = await gravar(
    '2026-11-21T19:00:00.000Z',
    [{ produto: lata, quantidade: 2, preco: '5.00' }],
    '10.00',
  );
  const vt4 = await gravar(
    '2026-11-21T19:30:00.000Z',
    [
      {
        produto: caipirinha,
        quantidade: 1,
        preco: '15.00',
        extra: {
          componentes_estoque: [
            { produto_id: limao.id, variacao_id: null, quantidade: '2.000', origem: 'ficha_tecnica' },
          ],
        },
      },
    ],
    '15.00',
    m.cliente.id,
  );
  await trocar(
    't1',
    vt1.venda.id,
    [{ origem: vt1.itens[0], quantidade: '1.000', valor: '5.00' }],
    'vale_troca',
    '2026-11-21T17:30:00.000Z',
  );
  await trocar(
    't6',
    vt1.venda.id,
    [{ origem: vt1.itens[0], quantidade: '1.000', valor: '5.00' }],
    'vale_troca',
    '2026-11-21T17:40:00.000Z',
  );
  await consultar(
    banco,
    "update trocas set status = 'cancelada', cancelada_em = '2026-11-21T17:45:00Z', motivo_cancelamento = 'Teste' where id = $1",
    [trocas.t6.id],
  );
  await trocar(
    't2',
    vt2.venda.id,
    [{ origem: vt2.itens[0], quantidade: '1.000', valor: '10.00', destino: 'avaria' }],
    'dinheiro',
    '2026-11-21T18:30:00.000Z',
  );
  await trocar(
    't7',
    vt3.venda.id,
    [{ origem: vt3.itens[0], quantidade: '2.000', valor: '10.00' }],
    'troca_imediata',
    '2026-11-21T20:00:00.000Z',
  );
  const vt5 = await gravar(
    '2026-11-21T20:10:00.000Z',
    [{ produto: lata, quantidade: 2, preco: '5.00' }],
    '10.00',
  );
  await trocar(
    't4',
    vt4.venda.id,
    [{ origem: vt4.itens[0], quantidade: '1.000', valor: '15.00' }],
    'vale_troca',
    '2026-11-21T21:00:00.000Z',
  );
  await trocar(
    't5',
    null,
    [{ produto: gelo.id, quantidade: '1.000', valor: '10.00' }],
    'dinheiro',
    '2026-11-21T22:00:00.000Z',
    m.cliente.id,
  );
  // 06:30 de 22/11 em Brasília (09:30Z), depois do corte, ainda na sessão de 21/11.
  const [itemV2] = (await consultar<ItemPayload>(
    banco,
    'select id, produto_id from itens_venda where venda_id = $1',
    [m.vendas.v2.id],
  )) as [ItemPayload];
  expect(itemV2.produto_id).toBe(fardo.id);
  await trocar(
    't3',
    m.vendas.v2.id,
    [{ origem: itemV2, quantidade: '1.000', valor: '50.00' }],
    'vale_troca',
    '2026-11-22T09:30:00.000Z',
  );

  // A troca do ERP na Loja Bairro (04:30 de 22/11 = 07:30Z, antes do corte das 05:00: dia 21/11).
  const b = m.pontos.bairro;
  const [itemBairro] = (await consultar<ItemPayload>(
    banco,
    'select id, produto_id from itens_venda where venda_id = $1',
    [m.vendaBairro.id],
  )) as [ItemPayload];
  const erp = uuidv7();
  const [{ codigo: codigoErp }] = (await consultar<{ codigo: number }>(
    banco,
    `insert into trocas (id, origem, loja_id, caixa_id, numero_caixa, venda_origem_id, operador_id, motivo, resolucao,
                         valor_total, ocorrida_em)
     values ($1, 'erp', $2, $3, $4, $5, $6, 'Produto vencido', 'dinheiro', 5.00, '2026-11-22T07:30:00Z')
     returning codigo`,
    [erp, b.loja, b.caixa, b.numero, m.vendaBairro.id, m.operador],
  )) as [{ codigo: number }];
  await consultar(
    banco,
    `insert into itens_troca (id, troca_id, sequencia, item_venda_origem_id, produto_id, quantidade, valor_unitario,
                              valor_total, destino)
     values ($1, $2, 1, $3, $4, 1, 5.0000, 5.00, 'estoque')`,
    [uuidv7(), erp, itemBairro.id, itemBairro.produto_id],
  );
  trocas.erp = { id: erp, codigo: Number(codigoErp) };

  // A troca do ERP na loja de treino (12:00 de 21/11 = 15:00Z): fora por padrão.
  const t = m.pontos.treino;
  const [itemTreino] = (await consultar<ItemPayload>(
    banco,
    'select id, produto_id from itens_venda where venda_id = $1',
    [m.vendaTreino.id],
  )) as [ItemPayload];
  const treino = uuidv7();
  const [{ codigo: codigoTreino }] = (await consultar<{ codigo: number }>(
    banco,
    `insert into trocas (id, origem, loja_id, caixa_id, numero_caixa, venda_origem_id, operador_id, motivo, resolucao,
                         valor_total, ocorrida_em)
     values ($1, 'erp', $2, $3, $4, $5, $6, 'Produto vencido', 'dinheiro', 10.00, '2026-11-21T15:00:00Z')
     returning codigo`,
    [treino, t.loja, t.caixa, t.numero, m.vendaTreino.id, m.operador],
  )) as [{ codigo: number }];
  await consultar(
    banco,
    `insert into itens_troca (id, troca_id, sequencia, item_venda_origem_id, produto_id, quantidade, valor_unitario,
                              valor_total, destino)
     values ($1, $2, 1, $3, $4, 1, 10.0000, 10.00, 'estoque')`,
    [uuidv7(), treino, itemTreino.id, itemTreino.produto_id],
  );
  trocas.treino = { id: treino, codigo: Number(codigoTreino) };

  // 23/11 na Loja Bairro: a VB (com o vendedor), a T8 (dois itens) e a T9 (a venda de origem que ainda não chegou).
  const vendedor = await criarUsuario(banco, {
    login: 'vendedortrocas',
    nome: 'VENDEDOR TROCAS',
    perfil: 'vendedor',
    lojas: [m.lojas.bairro],
  });
  await consultar(banco, 'update usuarios set vendedor = true where id = $1', [vendedor]);
  const pb = await m.novoPonto(m.lojas.bairro, 2);
  await m.aplicar(pb, 'caixa.aberto', {
    sessoes_caixa: {
      id: pb.sessao,
      loja_id: pb.loja,
      caixa_id: pb.caixa,
      numero_caixa: pb.numero,
      terminal_id: pb.terminal,
      operador_id: m.operador,
      status: 'aberta',
      dia_operacional: DIA_TROCAS_BAIRRO,
      aberta_em: '2026-11-23T11:00:00.000Z',
      abertura_automatica: false,
      fundo_troco: '0.00',
      sessao_anterior_id: null,
      valor_recebido_anterior: null,
      diferenca_recebimento: null,
      fechada_em: null,
    },
    movimentos_caixa: [],
    contagem_cedulas: null,
  });
  const vb = await gravarNo(
    pb,
    DIA_TROCAS_BAIRRO,
    '2026-11-23T15:00:00.000Z',
    [
      { produto: lata, quantidade: 1, preco: '5.00' },
      { produto: gelo, quantidade: 1, preco: '10.00' },
    ],
    '15.00',
    undefined,
    vendedor,
  );
  await trocarNo(
    pb,
    't8',
    vb.venda.id,
    [
      { origem: vb.itens[0], quantidade: '1.000', valor: '5.00' },
      { origem: vb.itens[1], quantidade: '1.000', valor: '10.00' },
    ],
    'vale_troca',
    '2026-11-23T16:00:00.000Z',
  );
  const vendaNaoSincronizadaId = uuidv7();
  await trocarNo(
    pb,
    't9',
    vendaNaoSincronizadaId,
    [{ origem: { id: uuidv7(), produto_id: lata.id }, quantidade: '1.000', valor: '5.00' }],
    'vale_troca',
    '2026-11-23T17:00:00.000Z',
  );

  return {
    ponto: p,
    pontoBairro: pb,
    vendedor,
    vendaNaoSincronizadaId,
    caipirinha,
    limao,
    vendas: {
      vt1: vt1.venda,
      vt2: vt2.venda,
      vt3: vt3.venda,
      vt4: vt4.venda,
      vt5: vt5.venda,
      vb: vb.venda,
    },
    trocas,
  };
}

/** O dia da baixa interna nos relatórios (F3-B52b): fora dos dias dos outros dados extras. */
export const DIA_BAIXA_INTERNA = '2026-11-25';

/**
 * Os números de 25/11/2026 da Loja Centro (`carregarExtrasBaixaInterna`), conferidos à mão: só a venda comum (5,00,
 * custo 3,00) e a misturada (60,00, custo 40,00) contam; a baixa interna (10,00) e a baixa cancelada (10,00) ficam fora
 * de tudo, inclusive das canceladas.
 */
export const ESPERADO_CENTRO_BAIXA_INTERNA = {
  quantidade: 2,
  total: '65.00',
  custo: '43.00',
  lucro: '22.00',
  canceladas: 0,
  /** A baixa interna finalizada (a cancelada não conta como baixa nem como venda). */
  baixasInternas: 1,
  totalBaixasInternas: '10.00',
} as const;

/** O motivo da baixa interna (a `observacao` da venda, que o caixa pede, F3-B52). */
export const MOTIVO_BAIXA = 'Latas amassadas no estoque';

export interface ExtrasBaixaInterna {
  /** O caixa novo da Loja Centro, com a sessão de 25/11 (as quatro vendas do dia). */
  ponto: PontoMassa;
  /** A forma de baixa interna do seed ("Avarias", `consumo_interno`). */
  formaBaixa: string;
  vendas: {
    /** 1 Lata 5,00 em dinheiro, com o Cliente Teste; custo 3,00. */
    comum: VendaMassa;
    /**
     * 2 Latas 10,00 pagas só com a forma de baixa interna, com o motivo (`MOTIVO_BAIXA`) e o Cliente Teste (forjado: o
     * caixa não pede cliente).
     */
    baixa: VendaMassa;
    /** 1 Gelo 10,00 pago só com a forma de baixa interna, cancelado no caixa (`credito_cancelado`). */
    baixaCancelada: VendaMassa;
    /** 1 Fardo 60,00 = 40,00 na forma de baixa interna + 20,00 em dinheiro, com o Cliente Teste: entra como venda. */
    misturada: VendaMassa;
  };
}

/**
 * Os dados extras da baixa interna nos relatórios de venda (F3-B52b; PDV 16.14; README da API › decisão 278; a regra
 * dos dados extras da massa): em **25/11/2026**, na Loja Centro, num caixa novo com a sessão do dia, pelo push real
 * (`venda.finalizada` e `venda.cancelada` v1: a condição dos relatórios lê só os pagamentos, qualquer que seja a versão
 * do evento), a venda comum, a baixa interna, a baixa cancelada e a misturada (com o alerta `BAIXA_INTERNA_MISTURADA`
 * do F3-B51). Não mudam os números dos outros dias.
 */
export async function carregarExtrasBaixaInterna(
  emp: EmpresaTeste,
  m: MassaVendas,
): Promise<ExtrasBaixaInterna> {
  const [{ id: formaBaixa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'consumo_interno' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  const p = await m.novoPonto(m.lojas.centro, 1);
  await m.aplicar(p, 'caixa.aberto', {
    sessoes_caixa: {
      id: p.sessao,
      loja_id: p.loja,
      caixa_id: p.caixa,
      numero_caixa: p.numero,
      terminal_id: p.terminal,
      operador_id: m.operador,
      status: 'aberta',
      dia_operacional: DIA_BAIXA_INTERNA,
      aberta_em: '2026-11-25T11:00:00.000Z',
      abertura_automatica: false,
      fundo_troco: '0.00',
      sessao_anterior_id: null,
      valor_recebido_anterior: null,
      diferenca_recebimento: null,
      fechada_em: null,
    },
    movimentos_caixa: [],
    contagem_cedulas: null,
  });
  const { lata, gelo, fardo } = m.produtos;
  const gravar = async (d: Omit<DadosVenda, 'dia'>, observacao?: string) => {
    const v = m.venda(p, { dia: DIA_BAIXA_INTERNA, ...d });
    if (observacao) (v.payload.vendas as Payload).observacao = observacao;
    await m.aplicar(p, 'venda.finalizada', v.payload);
    return v.venda;
  };
  // Horas de Brasília (UTC−3): 14:00 = 17:00Z.
  const comum = await gravar({
    finalizadaEm: '2026-11-25T17:00:00.000Z',
    clienteId: m.cliente.id,
    itens: [{ produto: lata, quantidade: 1, preco: '5.00' }],
    pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '5.00' }],
  });
  const baixa = await gravar(
    {
      finalizadaEm: '2026-11-25T17:30:00.000Z',
      clienteId: m.cliente.id,
      itens: [{ produto: lata, quantidade: 2, preco: '5.00' }],
      pagamentos: [{ forma: formaBaixa, tipo: 'consumo_interno', valor: '10.00' }],
    },
    MOTIVO_BAIXA,
  );
  const baixaCancelada = await gravar({
    finalizadaEm: '2026-11-25T18:00:00.000Z',
    itens: [{ produto: gelo, quantidade: 1, preco: '10.00' }],
    pagamentos: [{ forma: formaBaixa, tipo: 'consumo_interno', valor: '10.00' }],
  });
  await m.aplicar(p, 'venda.cancelada', {
    vendas: {
      id: baixaCancelada.id,
      status: 'cancelada',
      cancelada_em: '2026-11-25T18:10:00.000Z',
      cancelada_por_id: m.operador,
      cancelamento_autorizado_por_id: m.operador,
      motivo_cancelamento: 'Baixa lançada no produto errado',
      cancelamento_origem: 'pdv',
    },
    sessao_caixa_cancelamento_id: p.sessao,
    pagamentos_venda: [
      { id: baixaCancelada.pagamentos[0], status: 'estornado', estorno: 'credito_cancelado' },
    ],
    movimentos_caixa: [],
    transacoes_tef: [],
  });
  const misturada = await gravar({
    finalizadaEm: '2026-11-25T19:00:00.000Z',
    clienteId: m.cliente.id,
    itens: [{ produto: fardo, quantidade: 1, preco: '60.00' }],
    pagamentos: [
      { forma: formaBaixa, tipo: 'consumo_interno', valor: '40.00' },
      { forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '20.00' },
    ],
  });
  return { ponto: p, formaBaixa, vendas: { comum, baixa, baixaCancelada, misturada } };
}
