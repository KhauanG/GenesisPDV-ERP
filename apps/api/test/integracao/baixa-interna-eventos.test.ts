/**
 * Baixa interna na nuvem (Fase 3, F3-B51; PDV 16.14; ERP 10.2; MD 7.3; SYNC 10.1, 10.2, 10.4; D102, D232, D233, D237,
 * D238; README da API › decisão 276), pelo push real: na venda v3 paga só com a forma de baixa interna, o item (com o
 * lote do FEFO e o custo médio), o componente do combo, o insumo da ficha técnica, o complemento (próprio e pela ficha)
 * e o casco cobrado saem como `BAIXA_INTERNA`, e o vazio trazido e o casco emprestado forjados ficam com o tipo próprio;
 * o cancelamento pelo caixa e pelo ERP devolve tudo ao custo da saída (`ESTORNO_BAIXA_INTERNA`); a troca forjada de uma
 * baixa interna devolve o item ao custo da saída e o cancelamento seguinte estorna só o resto; a mistura com forma
 * comum e o `tipo_forma` do evento diferente do cadastro entram como venda com um `BAIXA_INTERNA_MISTURADA` só (também no
 * reenvio, sem vendedor), no painel, fechado pelo cancelamento ou pelo "Ciente"; a v1 e a v2 com os movimentos de
 * sempre, também pelo "Aplicar com novo número"; o `tipo_forma` de forma já usada recusado (e a primeira venda chegando
 * junto com a edição, nas duas ordens); a trava por versão da forma de baixa interna; e, no fim, o `recalcular-saldos`
 * idêntico. Cada teste usa caixas e produtos próprios: roda sozinho (`-t`) e em qualquer ordem.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ALERTA_BAIXA_INTERNA_MISTURADA,
  CODIGO_TERMINAIS_DESATUALIZADOS,
  CONTRATOS_EVENTOS,
  jcs,
  respostaPushSchema,
  VERSAO_PDV_R4,
  type Ativar,
  type ChaveComTerminaisDesatualizados,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { itemDerivadoDocumento } from '../../src/estoques/movimentos.js';
import { projecaoIdentica, verificarSaldos } from '../../src/estoques/recalcular.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  SENHA_TESTE,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
const MOTIVO_ERP = 'Baixa lançada com o produto errado no caixa';

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let estoqueLoja: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let baixa: string;
let un: string;
let tipoPadrao: string;
let tipoVazio: string;
let contaDespesa: string;

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const bearer = (token = tokenAdmin) => ({ Authorization: `Bearer ${token}` });
const agora = () => new Date().toISOString();
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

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

interface Ponto {
  caixa: string;
  numero: number;
  terminal: string;
  token: string;
  seq: number;
  venda: number;
  sessao: string;
}

let numeroCaixa = 0;

const linhaDoPonto = (p: Ponto) => ({
  loja_id: loja,
  caixa_id: p.caixa,
  numero_caixa: p.numero,
  terminal_id: p.terminal,
});

/** Envelope do contrato na `versao` dada (a v3 por padrão); as dependências a nuvem recalcula do payload. */
function evento(p: Ponto, tipo: keyof typeof CONTRATOS_EVENTOS, payload: Payload, versao = 3) {
  const contrato = CONTRATOS_EVENTOS[tipo];
  return {
    evento_id: uuidv7(),
    sequencia: ++p.seq,
    tipo,
    versao_schema: versao,
    agregado_tipo: contrato.agregadoTipo,
    agregado_id: (contrato.agregadoId as (x: unknown) => string)(payload),
    dependencias: [],
    ocorrido_em: agora(),
    relogio_confiavel: true,
    usuario_id: operador,
    contexto: { loja_id: loja, caixa_id: p.caixa, numero_caixa: p.numero, versao_app: '1.0.0' },
    payload,
    payload_sha256: createHash('sha256').update(jcs(payload), 'utf8').digest('hex'),
  };
}

type Resultado = { status: string; erro?: { codigo: string }; resultado?: Record<string, unknown> };

async function pushOk(p: Ponto, eventos: unknown[]): Promise<Resultado[]> {
  const r = await amb
    .http()
    .post('/sync/push')
    .set(cabecalhos(p.token))
    .send({ lote_id: uuidv7(), terminal_id: p.terminal, enviado_em: agora(), eventos });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  respostaPushSchema.parse(r.body);
  return r.body.resultados as Resultado[];
}

/** Um caixa com o terminal ativado pelo `/sync/ativar` real (o PDV 1.4.2 da fixture) e a sessão aberta há 4 h. */
async function novoPonto(): Promise<Ponto> {
  const numero = ++numeroCaixa;
  const [{ id: caixa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
    [loja, numero, `Caixa ${String(numero).padStart(2, '0')}`],
  )) as [{ id: string }];
  const g = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set(bearer())
    .send({ lojaId: loja, caixaId: caixa, descricao: 'PC do balcão', validadeHoras: 24 });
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
  const p: Ponto = {
    caixa,
    numero,
    terminal: r.body.terminal_id,
    token: r.body.token,
    seq: 0,
    venda: 0,
    sessao: uuidv7(),
  };
  const [aberto] = await pushOk(p, [
    evento(
      p,
      'caixa.aberto',
      {
        sessoes_caixa: {
          id: p.sessao,
          ...linhaDoPonto(p),
          operador_id: operador,
          status: 'aberta',
          dia_operacional: '2026-12-27',
          aberta_em: horasAtras(4),
          fundo_troco: '0.00',
        },
        movimentos_caixa: [],
      },
      1,
    ),
  ]);
  expect(aberto, JSON.stringify(aberto)).toMatchObject({ status: 'aplicado' });
  return p;
}

interface ItemTeste {
  produto: string;
  quantidade: string;
  preco?: string;
  extra?: Payload;
}

/** Um pagamento: a forma, o `tipo_forma` do evento e o valor (nulo = o que falta para o total). */
type PagamentoTeste = [forma: string, tipo: string, valor: string | null];

const centavos = (v: string) => Math.round(Number(v) * 100);

/** Venda finalizada; os pagamentos padrão são a baixa interna do total inteiro (a forma "Avarias" do seed). */
function venda(
  p: Ponto,
  itens: ItemTeste[],
  opcoes: { pagamentos?: PagamentoTeste[]; vasilhames?: Payload[]; numero?: number } = {},
) {
  const id = uuidv7();
  const numero = opcoes.numero ?? ++p.venda;
  const finalizada = horasAtras(0.5);
  const linhas = itens.map((i, n) => {
    const preco = i.preco ?? '5.0000';
    const valor = (Number(preco) * Number(i.quantidade)).toFixed(2);
    return {
      id: uuidv7(),
      venda_id: id,
      sequencia: n + 1,
      produto_id: i.produto,
      descricao: 'ITEM DE TESTE',
      unidade: 'UN',
      quantidade: i.quantidade,
      preco_tabela: preco,
      preco_unitario: preco,
      valor_bruto: valor,
      valor_liquido: valor,
      incluido_em: finalizada,
      componentes_estoque: [],
      ...i.extra,
    };
  });
  const total = linhas.reduce((s, l) => s + centavos(l.valor_liquido), 0);
  const pagamentos = opcoes.pagamentos ?? [[baixa, 'consumo_interno', null]];
  const fixos = pagamentos.reduce((s, [, , v]) => s + (v ? centavos(v) : 0), 0);
  return {
    vendas: {
      id,
      numero,
      numero_exibicao: `L01-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
      ...linhaDoPonto(p),
      sessao_caixa_id: p.sessao,
      tipo: 'pdv',
      status: 'finalizada',
      dia_operacional: '2026-12-27',
      operador_id: operador,
      cliente_id: null,
      subtotal_bruto: (total / 100).toFixed(2),
      total: (total / 100).toFixed(2),
      iniciada_em: finalizada,
      finalizada_em: finalizada,
    },
    itens_venda: linhas,
    pagamentos_venda: pagamentos.map(([forma, tipo, valor], n) => ({
      id: uuidv7(),
      venda_id: id,
      sequencia: n + 1,
      forma_pagamento_id: forma,
      descricao_forma: tipo === 'consumo_interno' ? 'Avarias' : 'Dinheiro',
      meio_pagamento_fiscal: tipo === 'consumo_interno' ? '90' : '01',
      tipo_forma: tipo,
      valor: valor ?? ((total - fixos) / 100).toFixed(2),
      lanca_quitada: true,
    })),
    vasilhames: opcoes.vasilhames ?? [],
  };
}

type Venda = ReturnType<typeof venda>;
const idItem = (v: Venda, n: number) => v.itens_venda[n]!.id;

/**
 * `venda.cancelada` forma A: o pagamento da baixa interna sai como `credito_cancelado` (sem dinheiro); o em dinheiro,
 * `dinheiro_devolvido` com o `estorno_venda` dele na gaveta.
 */
function cancelamentoA(p: Ponto, v: Venda) {
  const em = agora();
  const emDinheiro = v.pagamentos_venda.filter((pg) => pg.tipo_forma === 'dinheiro');
  return {
    vendas: {
      id: v.vendas.id,
      status: 'cancelada',
      cancelada_em: em,
      cancelada_por_id: operador,
      cancelamento_autorizado_por_id: operador,
      motivo_cancelamento: 'Baixa lançada com o produto errado',
      cancelamento_origem: 'pdv',
    },
    sessao_caixa_cancelamento_id: p.sessao,
    pagamentos_venda: v.pagamentos_venda.map((pg) => ({
      id: pg.id,
      status: 'estornado',
      estorno: pg.tipo_forma === 'dinheiro' ? 'dinheiro_devolvido' : 'credito_cancelado',
    })),
    movimentos_caixa: emDinheiro.map((pg) => ({
      id: uuidv7(),
      sessao_caixa_id: p.sessao,
      ...linhaDoPonto(p),
      tipo: 'estorno_venda',
      forma_pagamento_id: dinheiro,
      valor: pg.valor,
      operador_id: operador,
      quem_retira_usuario_id: null,
      quem_retira_nome: null,
      observacao: `Estorno da venda ${v.vendas.numero_exibicao}`,
      inf_adicionais: null,
      ocorrido_em: em,
      autorizado_por_id: operador,
      troca_id: null,
    })),
    transacoes_tef: [],
  };
}

async function criarProduto(corpo: Record<string, unknown>): Promise<string> {
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ unidadeId: un, precoVenda: '5', precoCusto: '2', ...corpo });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

async function efetivar(id: string) {
  const atual = await amb.http().get(`/api/acertos/${id}`).set(bearer());
  const r = await amb
    .http()
    .post(`/api/acertos/${id}/efetivar`)
    .set(bearer())
    .send({ versao: atual.body.versao });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

/** Entrada efetivada (lança na efetivação); `loteId` por linha quando o produto tem lote. */
async function entrada(itens: Array<[produto: string, quantidade: string, custo: string, loteId?: string]>) {
  const a = await amb
    .http()
    .post('/api/acertos')
    .set(bearer())
    .send({
      estoqueId: estoqueLoja,
      tipoAjuste: 'entrada',
      dataContagem: horasAtras(3),
      motivo: 'Saldo inicial',
      itens: itens.map(([produtoId, quantidade, custoUnitario, loteId]) => ({
        produtoId,
        quantidade,
        custoUnitario,
        ...(loteId ? { loteId } : {}),
      })),
    });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  await efetivar(a.body.id as string);
}

async function saldo(produto: string, tipo = tipoPadrao) {
  const [s] = await consultar<{ quantidade: string }>(
    emp.nomeBanco,
    `select quantidade::text from saldos_estoque
      where estoque_id = $1 and produto_id = $2 and tipo_estoque_id = $3`,
    [estoqueLoja, produto, tipo],
  );
  return s ? Number(s.quantidade) : 0;
}

interface MovimentoGravado {
  id: string;
  produto_id: string;
  tipo_movimento: string;
  quantidade: string;
  custo_unitario: string;
  custo_total: string;
  tipo_estoque_id: string;
  documento_item_id: string | null;
  lote_id: string | null;
  estorno_de_id: string | null;
}

const movimentosDaVenda = (vendaId: string) =>
  consultar<MovimentoGravado>(
    emp.nomeBanco,
    `select id, produto_id, tipo_movimento, quantidade::text, custo_unitario::text, custo_total::text,
            tipo_estoque_id, documento_item_id, lote_id, estorno_de_id
       from movimentos_estoque where documento_tipo = 'venda' and documento_id = $1
      order by produto_id, tipo_movimento, documento_item_id`,
    [vendaId],
  );

/** [produto, tipo, quantidade, custo total, item] de cada movimento, ordenado. */
const resumo = async (vendaId: string, tipos?: string[]) =>
  (await movimentosDaVenda(vendaId))
    .filter((m) => !tipos || tipos.includes(m.tipo_movimento))
    .map((m) => [m.produto_id, m.tipo_movimento, m.quantidade, m.custo_total, m.documento_item_id])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

/** Cada estorno é o espelho da sua saída: mesmo produto, quantidade oposta e o custo da saída (T20). */
async function conferirEstornos(vendaId: string, saidas: string[], estorno: string) {
  const movs = await movimentosDaVenda(vendaId);
  const porId = new Map(movs.map((m) => [m.id, m]));
  const estornos = movs.filter((m) => m.tipo_movimento === estorno);
  expect(estornos.length).toBe(movs.filter((m) => saidas.includes(m.tipo_movimento)).length);
  for (const e of estornos) {
    const s = porId.get(e.estorno_de_id!)!;
    expect(saidas).toContain(s.tipo_movimento);
    expect([e.produto_id, e.documento_item_id, e.lote_id, e.custo_unitario]).toEqual([
      s.produto_id,
      s.documento_item_id,
      s.lote_id,
      s.custo_unitario,
    ]);
    expect(Number(e.quantidade)).toBe(-Number(s.quantidade));
  }
  return estornos;
}

const alertasMisturada = (vendaId: string) =>
  consultar<{
    id: string;
    severidade: string;
    titulo: string;
    loja_id: string;
    entidade: string;
    registro_id: string;
    resolvido_em: Date | null;
    resolucao: string | null;
    dados: Record<string, unknown>;
  }>(
    emp.nomeBanco,
    `select id, severidade, titulo, loja_id, entidade, registro_id, resolvido_em, resolucao, dados from alertas
      where tipo = $1 and chave_deduplicacao = $2`,
    [ALERTA_BAIXA_INTERNA_MISTURADA, `baixa_interna_misturada:${vendaId}`],
  );

const fecharSessao = (p: Ponto) =>
  consultar(emp.nomeBanco, "update sessoes_caixa set status = 'fechada', fechada_em = now() where id = $1", [
    p.sessao,
  ]);

const cancelarNoErp = (vendaId: string) =>
  amb
    .http()
    .post(`/api/vendas/${vendaId}/cancelar`)
    .set(bearer())
    .send({ motivo: MOTIVO_ERP, formaDevolucao: 'dinheiro_cofre', confirmarAvisos: true });

const statusDoEvento = async (eventoId: string) =>
  (
    await consultar<{ id: string; status: string; erro_codigo: string | null }>(
      emp.nomeBanco,
      'select id, status, erro_codigo from eventos_recebidos where evento_id = $1',
      [eventoId],
    )
  )[0]!;

/** Os produtos da venda completa: lote (FEFO), custo médio, combo, ficha, complementos e o retornável. */
async function catalogoCompleto(sufixo: string) {
  const iogurte = await criarProduto({ nome: `IOGURTE ${sufixo}` });
  const [{ id: loteVelho }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'L-1', '2027-01-10') returning id",
    [iogurte],
  )) as [{ id: string }];
  const [{ id: loteNovo }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'L-2', '2027-02-10') returning id",
    [iogurte],
  )) as [{ id: string }];
  const agua = await criarProduto({ nome: `AGUA ${sufixo}` });
  const whisky = await criarProduto({ nome: `WHISKY ${sufixo}`, precoCusto: '80' });
  const energetico = await criarProduto({ nome: `ENERGETICO ${sufixo}`, precoCusto: '10' });
  const combo = await criarProduto({
    nome: `COMBO ${sufixo}`,
    tipo: 'kit',
    precoVenda: '120',
    componentes: [
      { tipo: 'kit', componenteId: whisky, quantidade: '1' },
      { tipo: 'kit', componenteId: energetico, quantidade: '1' },
    ],
  });
  const limao = await criarProduto({ nome: `LIMAO ${sufixo}`, tipo: 'materia_prima', precoVenda: '0' });
  const caipirinha = await criarProduto({
    nome: `CAIPIRINHA ${sufixo}`,
    tipo: 'produzido',
    usaFichaTecnica: true,
    precoVenda: '15',
    componentes: [{ tipo: 'ficha_tecnica', componenteId: limao, quantidade: '1' }],
  });
  const porcao = await criarProduto({ nome: `PORCAO ${sufixo}`, tipo: 'com_complementos' });
  const cheddar = await criarProduto({ nome: `CHEDDAR ${sufixo}`, tipo: 'materia_prima', precoVenda: '0' });
  const maionese = await criarProduto({ nome: `MAIONESE ${sufixo}`, tipo: 'materia_prima', precoVenda: '0' });
  const molhoCasa = await criarProduto({
    nome: `MOLHO DA CASA ${sufixo}`,
    tipo: 'produzido',
    usaFichaTecnica: true,
    precoVenda: '4',
    componentes: [{ tipo: 'ficha_tecnica', componenteId: maionese, quantidade: '0,1' }],
  });
  const [{ id: grupo }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into produtos_grupos_complementos (produto_id, nome, maximo) values ($1, 'Molhos', 5) returning id",
    [porcao],
  )) as [{ id: string }];
  const opcao = async (produtoId: string, ordem: number) =>
    (
      (await consultar<{ id: string }>(
        emp.nomeBanco,
        `insert into produtos_complementos (grupo_id, produto_id, preco_adicional, baixa_estoque, quantidade_baixa, ordem)
         values ($1, $2, '1.5000', true, '1.000', $3) returning id`,
        [grupo, produtoId, ordem],
      )) as [{ id: string }]
    )[0].id;
  const opCheddar = await opcao(cheddar, 0);
  const opMolho = await opcao(molhoCasa, 1);
  const casco = await criarProduto({
    nome: `CASCO ${sufixo}`,
    tipo: 'vasilhame',
    precoVenda: '1,50',
    precoCusto: '1',
  });
  const cheio = await criarProduto({
    nome: `CERV RET ${sufixo}`,
    precoVenda: '9',
    vasilhameProdutoId: casco,
    vasilhameQuantidade: 1,
  });
  const [{ id: cliente }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into pessoas (nome, tipo) values ($1, 'PF') returning id",
    [`CLIENTE ${sufixo}`],
  )) as [{ id: string }];
  // Um produto por linha do acerto: o segundo lote e a segunda água (o custo médio) em outro.
  await entrada([
    [iogurte, '5', '2', loteNovo],
    [agua, '10', '4'],
  ]);
  await entrada([
    [iogurte, '5', '2', loteVelho],
    [agua, '10', '2'],
    [whisky, '10', '80'],
    [energetico, '10', '10'],
    [limao, '100', '0.40'],
    [porcao, '10', '8'],
    [cheddar, '100', '0.50'],
    [maionese, '10', '12'],
    [cheio, '24', '4'],
    [casco, '10', '1'],
  ]);
  return {
    iogurte,
    loteVelho,
    agua,
    whisky,
    energetico,
    combo,
    limao,
    caipirinha,
    porcao,
    cheddar,
    maionese,
    opCheddar,
    opMolho,
    casco,
    cheio,
    cliente,
  };
}

type Catalogo = Awaited<ReturnType<typeof catalogoCompleto>>;

/** A venda com tudo: iogurte (FEFO), água (custo médio 3), combo, caipirinha, porção com 2 molhos e 3 retornáveis. */
function vendaCompleta(
  p: Ponto,
  k: Catalogo,
  opcoes: { pagamentos?: PagamentoTeste[]; emprestado?: boolean } = {},
) {
  const emprestados = opcoes.emprestado === false ? 0 : 1;
  const grupo = uuidv7();
  const doCombo = (componente: string) => ({
    origem_preco: 'kit_rateio',
    kit_grupo_id: grupo,
    kit_produto_id: k.combo,
    kit_descricao: 'COMBO',
    kit_quantidade: '1.000',
    kit_preco_unitario: '120.0000',
    kit_componente_id: componente,
    kit_alternativa_id: null,
    kit_acrescimo: '0.0000',
  });
  const v = venda(
    p,
    [
      { produto: k.iogurte, quantidade: '2.000' },
      { produto: k.agua, quantidade: '2.000' },
      { produto: k.whisky, quantidade: '1.000', preco: '100.0000', extra: doCombo('whisky') },
      { produto: k.energetico, quantidade: '1.000', preco: '20.0000', extra: doCombo('energetico') },
      {
        produto: k.caipirinha,
        quantidade: '2.000',
        preco: '15.0000',
        extra: {
          componentes_estoque: [
            { produto_id: k.limao, variacao_id: null, quantidade: '2.000', origem: 'ficha_tecnica' },
          ],
        },
      },
      { produto: k.porcao, quantidade: '1.000', preco: '30.0000' },
      { produto: k.cheio, quantidade: '3.000', preco: '9.0000' },
      { produto: k.casco, quantidade: '1.000', preco: '1.5000' },
    ],
    {
      pagamentos: opcoes.pagamentos,
      // Os 3 retornáveis: 1 casco cobrado, 1 vazio trazido e 1 emprestado (o caixa não aceita os dois últimos com a
      // forma de baixa interna; forjados, a nuvem aplica com o tipo próprio).
      vasilhames: [
        {
          produto_vasilhame_id: k.casco,
          devolvidos: 1,
          vendidos: 1,
          emprestados,
          pessoa_id: emprestados ? k.cliente : null,
        },
      ],
    },
  );
  // O casco cobrado é o do cheio (o item 7 ligado ao 6).
  v.itens_venda[7] = { ...v.itens_venda[7]!, vasilhame_item_origem_id: idItem(v, 6) } as never;
  const complementos = [
    {
      id: uuidv7(),
      item_venda_id: idItem(v, 5),
      complemento_id: k.opCheddar,
      grupo_nome: 'Molhos',
      descricao: 'Cheddar',
      quantidade: '2.000',
      preco_adicional: '0.0000',
      componentes_estoque: [],
    },
    {
      id: uuidv7(),
      item_venda_id: idItem(v, 5),
      complemento_id: k.opMolho,
      grupo_nome: 'Molhos',
      descricao: 'Molho da casa',
      quantidade: '1.000',
      preco_adicional: '0.0000',
      componentes_estoque: [
        { produto_id: k.maionese, variacao_id: null, quantidade: '0.100', origem: 'ficha_tecnica' },
      ],
    },
  ];
  return { v: { ...v, itens_venda_complementos: complementos }, complementos };
}

/** O `kit_componente_id` de cada item do combo é a posição dele no cadastro (`produtos_componentes`). */
async function comPosicoes(k: Catalogo, v: Venda) {
  const posicoes = await consultar<{ id: string; componente_id: string }>(
    emp.nomeBanco,
    "select id, componente_id from produtos_componentes where produto_id = $1 and tipo = 'kit'",
    [k.combo],
  );
  for (const item of v.itens_venda as Array<Record<string, unknown>>) {
    if (item.kit_componente_id === 'whisky')
      item.kit_componente_id = posicoes.find((x) => x.componente_id === k.whisky)!.id;
    if (item.kit_componente_id === 'energetico')
      item.kit_componente_id = posicoes.find((x) => x.componente_id === k.energetico)!.id;
  }
}

/** Os movimentos esperados da venda completa com o tipo de saída dado (BAIXA_INTERNA na v3, os de sempre antes). */
function esperados(
  k: Catalogo,
  v: Venda,
  complementos: Array<{ id: string }>,
  saida: (tipo: string) => string,
) {
  return [
    [k.iogurte, saida('VENDA_PDV'), '-2.000', '4.00', idItem(v, 0)],
    [k.agua, saida('VENDA_PDV'), '-2.000', '6.00', idItem(v, 1)],
    [k.whisky, saida('VENDA_PDV'), '-1.000', '80.00', idItem(v, 2)],
    [k.energetico, saida('VENDA_PDV'), '-1.000', '10.00', idItem(v, 3)],
    [k.limao, saida('BAIXA_INSUMO'), '-2.000', '0.80', idItem(v, 4)],
    [k.porcao, saida('VENDA_PDV'), '-1.000', '8.00', idItem(v, 5)],
    [k.cheddar, saida('VENDA_PDV'), '-2.000', '1.00', complementos[0]!.id],
    [k.maionese, saida('BAIXA_INSUMO'), '-0.100', '1.20', complementos[1]!.id],
    [k.cheio, saida('VENDA_PDV'), '-3.000', '12.00', idItem(v, 6)],
    [k.casco, saida('VASILHAME_VENDIDO'), '-1.000', '1.00', idItem(v, 7)],
    [k.casco, 'VASILHAME_DEVOLVIDO', '1.000', '1.00', itemDerivadoDocumento(v.vendas.id, 'vasilhames')],
    [k.casco, 'VASILHAME_EMPRESTADO', '-1.000', '1.00', itemDerivadoDocumento(v.vendas.id, 'vasilhames')],
  ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  [{ estoque_id: estoqueLoja }] = (await consultar<{ estoque_id: string }>(
    emp.nomeBanco,
    'select estoque_id from lojas where id = $1',
    [loja],
  )) as [{ estoque_id: string }];
  [{ id: operador }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from usuarios where login = 'admin'",
  )) as [{ id: string }];
  [{ id: dinheiro }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'dinheiro' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  [{ id: baixa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'consumo_interno' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  [{ id: contaDespesa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from planos_contas where tipo = 'despesa' and natureza = 'analitica' and excluido_em is null limit 1",
  )) as [{ id: string }];
  const tipos = await consultar<{ id: string; padrao: boolean; chave_sistema: string | null }>(
    emp.nomeBanco,
    'select id, padrao, chave_sistema from tipos_estoque',
  );
  tipoPadrao = tipos.find((t) => t.padrao)!.id;
  tipoVazio = tipos.find((t) => t.chave_sistema === 'vasilhame_vazio')!.id;
  const unidades = (await amb.http().get('/api/referencias/unidades').set(bearer())).body as Array<{
    id: string;
    sigla: string;
  }>;
  un = unidades.find((u) => u.sigla === 'UN')!.id;
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('venda de baixa interna na v3 (F3-B51; D232)', () => {
  it('item (lote do FEFO, custo médio), combo, ficha, complementos e casco cobrado saem como BAIXA_INTERNA; o vazio trazido e o emprestado forjados ficam com o tipo próprio; o cancelamento pelo caixa devolve tudo ao custo da saída', async () => {
    const p = await novoPonto();
    const k = await catalogoCompleto('B51A');
    const { v, complementos } = vendaCompleta(p, k);
    await comPosicoes(k, v);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { movimentos: 12 } });
    expect((r!.resultado as { alertas?: string[] }).alertas ?? []).not.toContain(
      ALERTA_BAIXA_INTERNA_MISTURADA,
    );
    const interna = (t: string) =>
      t.startsWith('VASILHAME_D') || t.startsWith('VASILHAME_E') ? t : 'BAIXA_INTERNA';
    expect(await resumo(v.vendas.id)).toEqual(esperados(k, v, complementos, interna));
    const movs = await movimentosDaVenda(v.vendas.id);
    // O FEFO consumiu o lote que vence primeiro; a água saiu pelo custo médio (10 a 2 + 10 a 4).
    expect(movs.find((m) => m.produto_id === k.iogurte)).toMatchObject({ lote_id: k.loteVelho });
    expect(movs.find((m) => m.produto_id === k.agua)).toMatchObject({ custo_unitario: '3.0000' });
    expect(movs.find((m) => m.tipo_movimento === 'VASILHAME_DEVOLVIDO')).toMatchObject({
      tipo_estoque_id: tipoVazio,
    });
    expect([
      await saldo(k.iogurte),
      await saldo(k.agua),
      await saldo(k.casco),
      await saldo(k.casco, tipoVazio),
    ]).toEqual([8, 18, 8, 1]);
    expect(await alertasMisturada(v.vendas.id)).toEqual([]);

    // Depois da baixa a água fica mais cara: o estorno volta ao custo da saída (3), não ao de agora.
    await entrada([[k.agua, '10', '9']]);
    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamentoA(p, v), 1)]);
    expect(c, JSON.stringify(c)).toMatchObject({ status: 'aplicado' });
    const estornos = await conferirEstornos(v.vendas.id, ['BAIXA_INTERNA'], 'ESTORNO_BAIXA_INTERNA');
    expect(estornos).toHaveLength(10);
    expect(estornos.find((e) => e.produto_id === k.agua)).toMatchObject({ custo_unitario: '3.0000' });
    await conferirEstornos(v.vendas.id, ['VASILHAME_EMPRESTADO'], 'ESTORNO_VASILHAME_EMPRESTADO');
    expect([
      await saldo(k.iogurte),
      await saldo(k.agua),
      await saldo(k.whisky),
      await saldo(k.limao),
      await saldo(k.cheddar),
      await saldo(k.maionese),
      await saldo(k.cheio),
      await saldo(k.casco),
    ]).toEqual([10, 30, 10, 100, 100, 10, 24, 10]);
  });

  it('o cancelamento pelo ERP devolve o combo, a ficha e o complemento ao custo da saída (ESTORNO_BAIXA_INTERNA)', async () => {
    const p = await novoPonto();
    const k = await catalogoCompleto('B51B');
    const { v } = vendaCompleta(p, k);
    await comPosicoes(k, v);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    await entrada([[k.whisky, '10', '120']]);
    await fecharSessao(p);
    const c = await cancelarNoErp(v.vendas.id);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const estornos = await conferirEstornos(v.vendas.id, ['BAIXA_INTERNA'], 'ESTORNO_BAIXA_INTERNA');
    expect(estornos).toHaveLength(10);
    expect(estornos.find((e) => e.produto_id === k.whisky)).toMatchObject({ custo_unitario: '80.0000' });
    expect([
      await saldo(k.whisky),
      await saldo(k.energetico),
      await saldo(k.limao),
      await saldo(k.porcao),
      await saldo(k.cheddar),
      await saldo(k.maionese),
    ]).toEqual([20, 10, 100, 10, 100, 10]);
  });
});

/**
 * `troca.registrada` v1 da venda `v`, devolvida em dinheiro (a saída `devolucao_troca` da gaveta): cada linha é o item
 * de origem, a quantidade e o valor. O caixa não oferece a troca de uma baixa interna (F3-B52); o evento forjado mostra
 * o que a nuvem faz se ele chegar (P6).
 */
function trocaEmDinheiro(
  p: Ponto,
  v: Venda,
  itens: Array<[item: number, quantidade: string, valor: string]>,
) {
  const id = uuidv7();
  const ocorrida = horasAtras(0.25);
  const total = (itens.reduce((s, [, , valor]) => s + centavos(valor), 0) / 100).toFixed(2);
  const movimentoCaixaId = uuidv7();
  return {
    trocas: {
      id,
      ...linhaDoPonto(p),
      sessao_caixa_id: p.sessao,
      venda_origem_id: v.vendas.id,
      sem_venda_origem: false,
      cliente_id: null,
      operador_id: operador,
      autorizado_por_id: operador,
      motivo: 'Embalagem danificada',
      resolucao: 'dinheiro',
      valor_total: total,
      vale_id: null,
      venda_nova_id: null,
      movimento_caixa_id: movimentoCaixaId,
      documento_fiscal_id: null,
      ocorrida_em: ocorrida,
      status: 'registrada',
    },
    itens_troca: itens.map(([n, quantidade, valor], i) => ({
      id: uuidv7(),
      troca_id: id,
      sequencia: i + 1,
      item_venda_origem_id: idItem(v, n),
      produto_id: v.itens_venda[n]!.produto_id,
      variacao_id: null,
      lote_id: null,
      quantidade,
      valor_unitario: (Number(valor) / Number(quantidade)).toFixed(4),
      valor_total: valor,
      destino: 'estoque',
      motivo: null,
    })),
    vales: [],
    movimentos_vale: [],
    movimentos_caixa: [
      {
        id: movimentoCaixaId,
        sessao_caixa_id: p.sessao,
        ...linhaDoPonto(p),
        tipo: 'devolucao_troca',
        forma_pagamento_id: null,
        valor: total,
        operador_id: operador,
        quem_retira_usuario_id: null,
        quem_retira_nome: null,
        observacao: 'Devolução da troca',
        inf_adicionais: null,
        ocorrido_em: ocorrida,
        autorizado_por_id: operador,
        troca_id: id,
      },
    ],
  };
}

describe('troca de uma venda de baixa interna (F3-B51)', () => {
  it('a mercadoria do item volta ao custo da saída (TROCA_PDV) e o cancelamento seguinte estorna só o resto: o saldo fecha com o físico; o insumo da ficha não volta', async () => {
    const p = await novoPonto();
    const agua = await criarProduto({ nome: 'AGUA TROCA B51' });
    const limao = await criarProduto({ nome: 'LIMAO TROCA B51' });
    const caipirinha = await criarProduto({ nome: 'CAIPIRINHA TROCA B51' });
    await entrada([
      [agua, '10', '2'],
      [limao, '10', '1'],
    ]);
    const v = venda(p, [
      { produto: agua, quantidade: '2.000' },
      {
        produto: caipirinha,
        quantidade: '2.000',
        preco: '15.0000',
        extra: {
          componentes_estoque: [
            { produto_id: limao, variacao_id: null, quantidade: '2.000', origem: 'ficha_tecnica' },
          ],
        },
      },
    ]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect((await movimentosDaVenda(v.vendas.id)).map((m) => m.tipo_movimento)).toEqual([
      'BAIXA_INTERNA',
      'BAIXA_INTERNA',
    ]);
    expect([await saldo(agua), await saldo(limao)]).toEqual([8, 8]);

    // A água fica mais cara depois da baixa: a troca devolve ao custo da saída (2), não ao de agora.
    await entrada([[agua, '10', '8']]);
    const t = trocaEmDinheiro(p, v, [
      [0, '1.000', '5.00'],
      [1, '1.000', '15.00'],
    ]);
    const [tr] = await pushOk(p, [evento(p, 'troca.registrada', t, 1)]);
    expect(tr, JSON.stringify(tr)).toMatchObject({ status: 'aplicado' });
    const entradas = await consultar<{ produto_id: string; quantidade: string; custo_unitario: string }>(
      emp.nomeBanco,
      `select produto_id, quantidade::text, custo_unitario::text from movimentos_estoque
        where documento_tipo = 'troca' and documento_id = $1 and tipo_movimento = 'TROCA_PDV'`,
      [t.trocas.id],
    );
    // Só a água volta: o produzido devolve só o valor, e o limão da ficha (mesmo tipo e item) fica de fora (D93, D218).
    expect(entradas).toEqual([{ produto_id: agua, quantidade: '1.000', custo_unitario: '2.0000' }]);
    expect([await saldo(agua), await saldo(limao)]).toEqual([19, 8]);
    const devolvidas = await consultar<{ id: string; quantidade_devolvida: string }>(
      emp.nomeBanco,
      'select id, quantidade_devolvida::text from itens_venda where venda_id = $1 order by sequencia',
      [v.vendas.id],
    );
    expect(devolvidas.map((d) => d.quantidade_devolvida)).toEqual(['1.000', '1.000']);

    // O cancelamento estorna o vendido menos o devolvido: 1 água (a outra já voltou pela troca) e o limão da caipirinha
    // que não voltou; a da trocada foi consumida (o produzido devolvido não devolve os insumos).
    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamentoA(p, v), 1)]);
    expect(c, JSON.stringify(c)).toMatchObject({ status: 'aplicado' });
    expect(await resumo(v.vendas.id, ['ESTORNO_BAIXA_INTERNA'])).toEqual(
      [
        [agua, 'ESTORNO_BAIXA_INTERNA', '1.000', '2.00', idItem(v, 0)],
        [limao, 'ESTORNO_BAIXA_INTERNA', '1.000', '1.00', idItem(v, 1)],
      ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    );
    expect([await saldo(agua), await saldo(limao)]).toEqual([20, 9]);
  });
});

describe('baixa interna misturada (F3-B51; D233)', () => {
  it('com forma comum: entra como venda, um alerta crítico só (também no reenvio e sem vendedor), no painel; o cancelamento pelo caixa fecha', async () => {
    const p = await novoPonto();
    const agua = await criarProduto({ nome: 'AGUA MISTURA B51' });
    await entrada([[agua, '20', '2']]);
    const v = venda(p, [{ produto: agua, quantidade: '2.000' }], {
      pagamentos: [
        [baixa, 'consumo_interno', '4.00'],
        [dinheiro, 'dinheiro', null],
      ],
    });
    const ev = evento(p, 'venda.finalizada', v);
    const [r] = await pushOk(p, [ev]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { alertas: expect.arrayContaining([ALERTA_BAIXA_INTERNA_MISTURADA]) },
    });
    expect(await resumo(v.vendas.id)).toEqual([[agua, 'VENDA_PDV', '-2.000', '4.00', idItem(v, 0)]]);
    const [alerta, ...outros] = await alertasMisturada(v.vendas.id);
    expect(outros).toEqual([]);
    const caixa = String(p.numero).padStart(2, '0');
    expect(alerta).toMatchObject({
      severidade: 'critico',
      titulo:
        `Venda ${v.vendas.numero_exibicao} do caixa ${caixa}: baixa interna misturada com outra forma; entrou como ` +
        'venda. Confira e, se for o caso, cancele.',
      loja_id: loja,
      entidade: 'vendas',
      registro_id: v.vendas.id,
      resolvido_em: null,
    });
    expect(alerta!.dados.pagamentos).toEqual([
      expect.objectContaining({
        forma_pagamento_id: baixa,
        tipo_forma: 'consumo_interno',
        tipo_forma_cadastro: 'consumo_interno',
      }),
      expect.objectContaining({
        forma_pagamento_id: dinheiro,
        tipo_forma: 'dinheiro',
        tipo_forma_cadastro: 'dinheiro',
      }),
    ]);
    // O reenvio do mesmo evento e a mesma venda num evento novo não abrem outro.
    expect((await pushOk(p, [ev]))[0]).toMatchObject({ status: 'duplicado' });
    expect((await pushOk(p, [evento(p, 'venda.finalizada', v)]))[0]).toMatchObject({
      status: 'aplicado',
      resultado: { ja_existia: true },
    });
    expect(await alertasMisturada(v.vendas.id)).toHaveLength(1);
    // No painel de críticos (D40), com o link à venda; e no detalhe da venda.
    const painel = await amb.http().get('/api/dashboard').set(bearer());
    expect(painel.status, JSON.stringify(painel.body)).toBe(200);
    expect(painel.body.alertasCriticos.recentes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: alerta!.id, vendaId: v.vendas.id })]),
    );
    const detalhe = await amb.http().get(`/api/vendas/${v.vendas.id}`).set(bearer());
    expect(detalhe.body.alertas).toEqual(
      expect.arrayContaining([expect.objectContaining({ tipo: ALERTA_BAIXA_INTERNA_MISTURADA })]),
    );

    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamentoA(p, v), 1)]);
    expect(c, JSON.stringify(c)).toMatchObject({ status: 'aplicado' });
    await conferirEstornos(v.vendas.id, ['VENDA_PDV'], 'CANC_VENDA_PDV');
    const [fechado] = await alertasMisturada(v.vendas.id);
    expect(fechado!.resolvido_em).not.toBeNull();
    expect(fechado!.resolucao).toMatch(/cancelada/);
  });

  it('tipo_forma do evento diferente do cadastro (nos dois sentidos): entra como venda com o alerta; o ERP cancela e fecha, o "Ciente" fecha o outro', async () => {
    const p = await novoPonto();
    const agua = await criarProduto({ nome: 'AGUA DIVERGENTE B51' });
    await entrada([[agua, '20', '2']]);
    // A forma Dinheiro com o tipo de baixa interna no evento, e a de baixa interna com o tipo dinheiro.
    const a = venda(p, [{ produto: agua, quantidade: '1.000' }], {
      pagamentos: [[dinheiro, 'consumo_interno', null]],
    });
    const b = venda(p, [{ produto: agua, quantidade: '1.000' }], { pagamentos: [[baixa, 'dinheiro', null]] });
    const res = await pushOk(p, [evento(p, 'venda.finalizada', a), evento(p, 'venda.finalizada', b)]);
    expect(
      res.map((x) => x.status),
      JSON.stringify(res),
    ).toEqual(['aplicado', 'aplicado']);
    for (const x of [a, b]) {
      expect((await resumo(x.vendas.id)).map((m) => m[1])).toEqual(['VENDA_PDV']);
      expect(await alertasMisturada(x.vendas.id)).toHaveLength(1);
    }
    expect((await alertasMisturada(a.vendas.id))[0]!.dados.pagamentos).toEqual([
      expect.objectContaining({ tipo_forma: 'consumo_interno', tipo_forma_cadastro: 'dinheiro' }),
    ]);
    // F3-B52b: a condição única (`baixaInterna`) também olha o cadastro da forma. A `a`, só com o `consumo_interno` no
    // pagamento e a forma Dinheiro no cadastro, não é baixa interna: é venda (fica nos totais e nos relatórios) e o
    // cancelamento pelo ERP pede a forma de devolução do dinheiro que o cliente pagou.
    for (const x of [a, b]) {
      const detalhe = await amb.http().get(`/api/vendas/${x.vendas.id}`).set(bearer());
      expect(detalhe.status, JSON.stringify(detalhe.body)).toBe(200);
      expect(detalhe.body).toMatchObject({ baixaInterna: false });
    }

    await fecharSessao(p);
    const previa = await amb.http().get(`/api/vendas/${a.vendas.id}/cancelamento`).set(bearer());
    expect(previa.status, JSON.stringify(previa.body)).toBe(200);
    expect(previa.body).toMatchObject({ baixaInterna: false, exigeFormaDevolucao: true });
    expect(Number(previa.body.valorADevolver)).toBeGreaterThan(0);
    const c = await cancelarNoErp(a.vendas.id);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body).toMatchObject({ status: 'cancelada', baixaInterna: false });
    expect((await alertasMisturada(a.vendas.id))[0]!.resolvido_em).not.toBeNull();
    const [alertaB] = await alertasMisturada(b.vendas.id);
    const ciente = await amb
      .http()
      .post(`/api/vales/alertas/${alertaB!.id}/ciente`)
      .set(bearer())
      .send({ resolucao: 'Conferido com o operador: era venda' });
    expect(ciente.status, JSON.stringify(ciente.body)).toBe(204);
    expect((await alertasMisturada(b.vendas.id))[0]!.resolvido_em).not.toBeNull();
  });
});

describe('PDV instalado: v1 e v2 (F3-B51; compatibilidade)', () => {
  it('a mesma baixa interna na v1 e na v2 sai como venda (VENDA_PDV, VASILHAME_VENDIDO, BAIXA_INSUMO), sem alerta; a misturada na v2 alerta', async () => {
    const p = await novoPonto();
    const k = await catalogoCompleto('B51C');
    // A v1 e a v2 não aceitam o casco emprestado (F3-B39): só o cobrado e o trazido.
    const v1 = vendaCompleta(p, k, { emprestado: false });
    const v2 = vendaCompleta(p, k, { emprestado: false });
    await comPosicoes(k, v1.v);
    await comPosicoes(k, v2.v);
    const { itens_venda_complementos: _semComplementosNaV1, ...payloadV1 } = v1.v;
    const res = await pushOk(p, [
      evento(p, 'venda.finalizada', payloadV1, 1),
      evento(p, 'venda.finalizada', v2.v, 2),
    ]);
    expect(
      res.map((x) => x.status),
      JSON.stringify(res),
    ).toEqual(['aplicado', 'aplicado']);
    const comum = (t: string) => t;
    // A v1 não baixa os complementos (F3-B14): só os itens.
    const semEmprestimo = (v: (typeof v1)['v'], complementos: Array<{ id: string }>) =>
      esperados(k, v, complementos, comum).filter((m) => m[1] !== 'VASILHAME_EMPRESTADO');
    expect(await resumo(v1.v.vendas.id)).toEqual(
      semEmprestimo(v1.v, v1.complementos).filter((m) => m[0] !== k.cheddar && m[0] !== k.maionese),
    );
    expect(await resumo(v2.v.vendas.id)).toEqual(semEmprestimo(v2.v, v2.complementos));
    expect(await alertasMisturada(v1.v.vendas.id)).toEqual([]);
    expect(await alertasMisturada(v2.v.vendas.id)).toEqual([]);

    const agua = await criarProduto({ nome: 'AGUA MISTURA V2 B51' });
    await entrada([[agua, '20', '2']]);
    const m = venda(p, [{ produto: agua, quantidade: '2.000' }], {
      pagamentos: [
        [baixa, 'consumo_interno', '4.00'],
        [dinheiro, 'dinheiro', null],
      ],
    });
    await pushOk(p, [evento(p, 'venda.finalizada', m, 2)]);
    expect(await alertasMisturada(m.vendas.id)).toHaveLength(1);
  });

  it('"Aplicar com novo número" (o Reprocessar) dá o mesmo resultado: a v3 como BAIXA_INTERNA, a v2 como venda', async () => {
    const p = await novoPonto();
    const agua = await criarProduto({ nome: 'AGUA REPROCESSAR B51' });
    await entrada([[agua, '20', '2']]);
    const ocupa = venda(p, [{ produto: agua, quantidade: '1.000' }], {
      pagamentos: [[dinheiro, 'dinheiro', null]],
    });
    await pushOk(p, [evento(p, 'venda.finalizada', ocupa)]);
    const colidem = [2, 3].map((versao) => {
      const v = venda(p, [{ produto: agua, quantidade: '1.000' }], { numero: ocupa.vendas.numero });
      return { versao, v, ev: evento(p, 'venda.finalizada', v, versao) };
    });
    const res = await pushOk(
      p,
      colidem.map((c) => c.ev),
    );
    expect(res.map((x) => x.erro?.codigo)).toEqual(['NUMERO_VENDA_DUPLICADO', 'NUMERO_VENDA_DUPLICADO']);
    for (const { ev } of colidem) {
      const linha = await statusDoEvento(ev.evento_id);
      const r = await amb.http().post(`/api/eventos-recebidos/${linha.id}/aplicar-novo-numero`).set(bearer());
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body).toMatchObject({ status: 'aplicado' });
    }
    expect((await resumo(colidem[0]!.v.vendas.id)).map((m) => m[1])).toEqual(['VENDA_PDV']);
    expect((await resumo(colidem[1]!.v.vendas.id)).map((m) => m[1])).toEqual(['BAIXA_INTERNA']);
    expect(await saldo(agua)).toBe(17);
  });
});

describe('tipo da forma usada em venda não muda (F3-B51; D238)', () => {
  async function criarForma(corpo: Record<string, unknown>) {
    const r = await amb
      .http()
      .post('/api/formas-pagamento')
      .set(bearer())
      .send({ meioPagamentoFiscal: '99', descricaoFiscal: 'Outros', ...corpo });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as { id: string; versao: number; usadaEmVenda: boolean };
  }

  async function corpoAtual(id: string): Promise<Record<string, unknown>> {
    const d = await amb.http().get(`/api/formas-pagamento/${id}`).set(bearer());
    expect(d.status).toBe(200);
    const {
      id: _i,
      criadoEm: _c,
      atualizadoEm: _a,
      atualizadoPorNome: _n,
      senhaLiberacaoDefinida: _s,
      usadaEmVenda: _u,
      ...corpo
    } = d.body as Record<string, unknown>;
    return corpo;
  }

  const alterar = async (id: string, mudar: Record<string, unknown>) =>
    amb
      .http()
      .put(`/api/formas-pagamento/${id}`)
      .set(bearer())
      .send({ ...(await corpoAtual(id)), ...mudar });

  it('forma usada: o tipo é recusado (422 no campo tipoForma), o resto grava; a forma nunca usada muda', async () => {
    const p = await novoPonto();
    const agua = await criarProduto({ nome: 'AGUA FORMA USADA B51' });
    const usada = await criarForma({ descricao: 'Fiado B51', tipoForma: 'outros' });
    const livre = await criarForma({ descricao: 'Outra B51', tipoForma: 'outros' });
    expect(usada.usadaEmVenda).toBe(false);
    const v = venda(p, [{ produto: agua, quantidade: '1.000' }], {
      pagamentos: [[usada.id, 'outros', null]],
    });
    expect((await pushOk(p, [evento(p, 'venda.finalizada', v)]))[0]).toMatchObject({ status: 'aplicado' });

    const recusa = await alterar(usada.id, { tipoForma: 'pix' });
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
    expect(recusa.body.campos.tipoForma[0]).toMatch(/já foi usada em venda/);
    const outra = await alterar(usada.id, { descricao: 'Fiado Balcão B51' });
    expect(outra.status, JSON.stringify(outra.body)).toBe(200);
    expect(outra.body).toMatchObject({ tipoForma: 'outros', usadaEmVenda: true });
    const muda = await alterar(livre.id, { tipoForma: 'pix' });
    expect(muda.status, JSON.stringify(muda.body)).toBe(200);
    expect(muda.body).toMatchObject({ tipoForma: 'pix', usadaEmVenda: false });
  });

  /**
   * A primeira venda com a forma chegando junto com a edição do tipo: a transação de teste segura a 7300001, o push
   * para depois do `preparar` (que já leu o tipo de antes) e a edição espera na mesma trava; a ordem da fila decide.
   */
  async function corrida(ordem: 'venda_primeiro' | 'edicao_primeiro') {
    const p = await novoPonto();
    const agua = await criarProduto({ nome: `AGUA CORRIDA ${ordem} B51` });
    await entrada([[agua, '10', '2']]);
    // Inativa: a trava por versão não entra; o handler aplica a forma do cadastro esteja ela ativa ou não.
    const forma = await criarForma({
      descricao: `Avaria ${ordem === 'venda_primeiro' ? 'A' : 'B'} B51`,
      tipoForma: 'consumo_interno',
      meioPagamentoFiscal: '90',
      descricaoFiscal: null,
      lancaQuitada: true,
      planoContasId: contaDespesa,
      ativa: false,
    });
    const corpo = { ...(await corpoAtual(forma.id)), tipoForma: 'outros', planoContasId: null };
    const v = venda(p, [{ produto: agua, quantidade: '1.000' }], {
      pagamentos: [[forma.id, 'consumo_interno', null]],
    });
    // Só os pedidos deste banco: o `pg_locks` é do cluster inteiro, toda empresa usa a mesma 7300001 e a integração roda
    // dois arquivos ao mesmo tempo (`maxWorkers: 2`), alguns segurando a trava de propósito (como o `notas-entrada`).
    const esperando = async (n: number) => {
      for (let i = 0; i < 100; i++) {
        const [{ total }] = (await consultar<{ total: number }>(
          emp.nomeBanco,
          `select count(*)::int as total from pg_locks
            where locktype = 'advisory' and objid = 7300001 and not granted
              and database = (select oid from pg_database where datname = current_database())`,
        )) as [{ total: number }];
        if (total >= n) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`a fila da 7300001 não chegou a ${n}`);
    };
    const c = await conectar(emp.nomeBanco);
    try {
      await c.query('begin');
      await c.query('select fn_trava_versao()');
      const venda1 = () => pushOk(p, [evento(p, 'venda.finalizada', v)]);
      // O supertest só manda a requisição no `then`: o `.then` a dispara já.
      const edicao = () =>
        amb
          .http()
          .put(`/api/formas-pagamento/${forma.id}`)
          .set(bearer())
          .send(corpo)
          .then((r) => r);
      let push: ReturnType<typeof venda1>;
      let put: ReturnType<typeof edicao>;
      if (ordem === 'venda_primeiro') {
        push = venda1();
        await esperando(1);
        put = edicao();
        await esperando(2);
      } else {
        put = edicao();
        await esperando(1);
        push = venda1();
        await esperando(2);
      }
      await c.query('commit');
      return { forma, agua, v, push: (await push)[0]!, put: await put };
    } finally {
      await c.end();
    }
  }

  it('a venda primeiro: baixa interna aplicada e a edição do tipo recusada', async () => {
    const { v, push, put } = await corrida('venda_primeiro');
    expect(push, JSON.stringify(push)).toMatchObject({ status: 'aplicado' });
    expect((await resumo(v.vendas.id)).map((m) => m[1])).toEqual(['BAIXA_INTERNA']);
    expect(await alertasMisturada(v.vendas.id)).toEqual([]);
    expect(put.status, JSON.stringify(put.body)).toBe(422);
    expect(put.body.campos).toHaveProperty('tipoForma');
  });

  it('a edição primeiro: o tipo muda, a venda refaz a transação, entra como venda e alerta a mistura', async () => {
    const { forma, v, push, put } = await corrida('edicao_primeiro');
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toMatchObject({ tipoForma: 'outros' });
    expect(push, JSON.stringify(push)).toMatchObject({ status: 'aplicado' });
    expect((await resumo(v.vendas.id)).map((m) => m[1])).toEqual(['VENDA_PDV']);
    expect((await alertasMisturada(v.vendas.id))[0]!.dados.pagamentos).toEqual([
      expect.objectContaining({
        forma_pagamento_id: forma.id,
        tipo_forma: 'consumo_interno',
        tipo_forma_cadastro: 'outros',
      }),
    ]);
  });
});

describe('trava por versão da forma de baixa interna (F3-B51; D237)', () => {
  let lojaA: string;
  let lojaB: string;
  let terminalA: string;
  let gerenteB: string;

  async function criarTerminal(lojaId: string, numero: number, versao: string | null) {
    const [caixa] = await consultar<{ id: string }>(
      emp.nomeBanco,
      'insert into caixas (loja_id, numero) values ($1, $2) returning id',
      [lojaId, numero],
    );
    const [t] = await consultar<{ id: string }>(
      emp.nomeBanco,
      `insert into terminais (loja_id, caixa_id, ativado_em, status, versao_app)
       values ($1, $2, now(), 'ativo', $3) returning id`,
      [lojaId, caixa!.id, versao],
    );
    return t!.id;
  }

  beforeAll(async () => {
    lojaA = await criarLoja(emp.nomeBanco, 7, 'Loja 7 - Antiga');
    lojaB = await criarLoja(emp.nomeBanco, 8, 'Loja 8 - Nova');
    terminalA = await criarTerminal(lojaA, 1, '0.14.1');
    await criarTerminal(lojaB, 1, VERSAO_PDV_R4);
    await criarUsuario(emp.nomeBanco, { login: 'gerente_b51', perfil: 'gerente', lojas: [lojaB] });
    gerenteB = await amb.entrar(emp.codigo, 'gerente_b51', SENHA_TESTE);
  });

  const formaBaixa = (corpo: Record<string, unknown>, token = tokenAdmin) =>
    amb
      .http()
      .post('/api/formas-pagamento')
      .set(bearer(token))
      .send({
        descricao: `Baixa ${uuidv7().slice(-6)}`,
        tipoForma: 'consumo_interno',
        meioPagamentoFiscal: '90',
        lancaQuitada: true,
        planoContasId: contaDespesa,
        usaPdv: true,
        ativa: true,
        ...corpo,
      });

  async function alterar(id: string, mudar: Record<string, unknown>, token = tokenAdmin) {
    const d = await amb.http().get(`/api/formas-pagamento/${id}`).set(bearer(token));
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const {
      id: _i,
      criadoEm: _c,
      atualizadoEm: _a,
      atualizadoPorNome: _n,
      senhaLiberacaoDefinida: _s,
      usadaEmVenda: _u,
      ...corpo
    } = d.body as Record<string, unknown>;
    return amb
      .http()
      .put(`/api/formas-pagamento/${id}`)
      .set(bearer(token))
      .send({ ...corpo, ...mudar });
  }

  const travada = (r: { status: number; body: Record<string, unknown> }, campo: string) => {
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body).toMatchObject({
      codigo: 'REGRA_NEGOCIO',
      detalhes: { codigo: CODIGO_TERMINAIS_DESATUALIZADOS },
    });
    expect(r.body.campos).toHaveProperty(campo);
    const [chave] = (r.body.detalhes as { chaves: ChaveComTerminaisDesatualizados[] }).chaves;
    expect(chave).toMatchObject({
      chave: 'tipo_forma:consumo_interno',
      versaoMinima: VERSAO_PDV_R4,
      trava: true,
    });
    return chave!;
  };

  it('criar já ativa: na loja com caixa antigo (e em todas) recusa com a lista; na loja só com caixas novos, grava', async () => {
    const chave = travada(await formaBaixa({ lojaIds: [lojaA] }), 'tipoForma');
    expect(chave.terminais.map((t) => t.id)).toEqual([terminalA]);
    expect(chave.terminais[0]).toMatchObject({
      lojaNome: 'Loja 7 - Antiga',
      numeroCaixa: 1,
      versaoApp: '0.14.1',
    });
    expect(travada(await formaBaixa({ lojaIds: [] }), 'tipoForma').terminais.map((t) => t.id)).toContain(
      terminalA,
    );
    // O caixa antigo é de outra loja: não trava.
    expect((await formaBaixa({ lojaIds: [lojaB] })).status).toBe(201);
    // Inativa ou fora do PDV, sempre grava.
    expect((await formaBaixa({ lojaIds: [lojaA], ativa: false })).status).toBe(201);
    expect((await formaBaixa({ lojaIds: [lojaA], usaPdv: false })).status).toBe(201);
  });

  it('ativar, ligar o PDV e acrescentar loja recusam com o caixa antigo; regravar, desativar e tirar loja sempre podem', async () => {
    const inativa = (await formaBaixa({ lojaIds: [lojaA], ativa: false })).body as { id: string };
    travada(await alterar(inativa.id, { ativa: true }), 'ativa');
    expect((await alterar(inativa.id, { descricao: 'Avarias da loja 7' })).status).toBe(200);
    expect((await alterar(inativa.id, { ativa: true, usaPdv: false })).status).toBe(200);
    travada(await alterar(inativa.id, { usaPdv: true }), 'usaPdv');

    const daB = (await formaBaixa({ lojaIds: [lojaB] })).body as { id: string };
    travada(await alterar(daB.id, { lojaIds: [lojaB, lojaA] }), 'lojaIds');
    travada(await alterar(daB.id, { lojaIds: [] }), 'lojaIds');
    expect((await alterar(daB.id, { descricao: 'Consumo da loja 8' })).status).toBe(200);
    expect((await alterar(daB.id, { ativa: false })).status).toBe(200);

    // Um tipo comum que vira baixa interna, ativa no PDV da loja antiga: trava no tipo.
    const comum = (
      await amb
        .http()
        .post('/api/formas-pagamento')
        .set(bearer())
        .send({ descricao: 'Comum B51', meioPagamentoFiscal: '90', lojaIds: [lojaA] })
    ).body as { id: string };
    travada(
      await alterar(comum.id, {
        tipoForma: 'consumo_interno',
        lancaQuitada: true,
        planoContasId: contaDespesa,
      }),
      'tipoForma',
    );

    // Atualizado o caixa da loja 7, ativar passa.
    await consultar(emp.nomeBanco, 'update terminais set versao_app = $2 where id = $1', [
      terminalA,
      VERSAO_PDV_R4,
    ]);
    try {
      expect((await alterar(inativa.id, { usaPdv: true })).status).toBe(200);
    } finally {
      await consultar(emp.nomeBanco, "update terminais set versao_app = '0.14.1' where id = $1", [terminalA]);
    }
  });

  it('gerente só da loja 8: a forma de todas as lojas conta o caixa da loja 7 sem os detalhes; a forma da loja 7 é 403', async () => {
    const chave = travada(await formaBaixa({ lojaIds: [] }, gerenteB), 'tipoForma');
    expect(chave.terminais).toEqual([]);
    expect(chave.outrasLojas).toBeGreaterThanOrEqual(1);
    expect((await formaBaixa({ lojaIds: [lojaA] }, gerenteB)).status).toBe(403);
    expect((await formaBaixa({ lojaIds: [lojaB] }, gerenteB)).status).toBe(201);
  });
});

describe('cancelamento de uma baixa interna sem dinheiro de cliente (F3-B52b)', () => {
  it('pelo ERP: a prévia não pede a forma de devolução e não tem valor a devolver; cancela sem a forma e registra a baixa', async () => {
    const p = await novoPonto();
    const agua = await criarProduto({ nome: 'AGUA PREVIA B52B' });
    await entrada([[agua, '10', '2']]);
    const v = venda(p, [{ produto: agua, quantidade: '2.000' }]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    // A venda comum do mesmo caixa fechado, para comparar: essa pede a forma.
    const comum = venda(p, [{ produto: agua, quantidade: '1.000' }], {
      pagamentos: [[dinheiro, 'dinheiro', null]],
    });
    expect((await pushOk(p, [evento(p, 'venda.finalizada', comum)]))[0]).toMatchObject({
      status: 'aplicado',
    });
    await fecharSessao(p);
    const previa = await amb.http().get(`/api/vendas/${v.vendas.id}/cancelamento`).set(bearer());
    expect(previa.status, JSON.stringify(previa.body)).toBe(200);
    expect(previa.body).toMatchObject({
      podeCancelar: true,
      exigeFormaDevolucao: false,
      baixaInterna: true,
      valorADevolver: '0.00',
      vale: null,
    });
    const previaComum = await amb.http().get(`/api/vendas/${comum.vendas.id}/cancelamento`).set(bearer());
    expect(previaComum.body).toMatchObject({
      exigeFormaDevolucao: true,
      baixaInterna: false,
      valorADevolver: '5.00',
    });
    const c = await amb
      .http()
      .post(`/api/vendas/${v.vendas.id}/cancelar`)
      .set(bearer())
      .send({ motivo: MOTIVO_ERP, confirmarAvisos: true });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body).toMatchObject({ status: 'cancelada', baixaInterna: true });
    await conferirEstornos(v.vendas.id, ['BAIXA_INTERNA'], 'ESTORNO_BAIXA_INTERNA');
    expect(await saldo(agua)).toBe(9);
    const [auditoria] = await consultar<{ descricao: string; depois: Record<string, unknown> }>(
      emp.nomeBanco,
      "select descricao, depois from auditoria where entidade = 'vendas' and registro_id = $1 and acao = 'cancelar'",
      [v.vendas.id],
    );
    expect(auditoria!.descricao).toMatch(/^Baixa interna .* não há dinheiro a devolver/);
    expect(auditoria!.depois).toMatchObject({
      baixa_interna: true,
      forma_devolucao: null,
      valor_a_devolver: '0.00',
      pendente_fase_4: { forma_devolucao: null, valor: null },
    });
  });

  it('pelo caixa, o devolvido_em_dinheiro forjado de uma baixa interna não é recusado (fato consumado): aplica como hoje', async () => {
    const p = await novoPonto();
    const agua = await criarProduto({ nome: 'AGUA DINHEIRO B52B' });
    await entrada([[agua, '10', '2']]);
    const v = venda(p, [{ produto: agua, quantidade: '2.000' }]);
    expect((await pushOk(p, [evento(p, 'venda.finalizada', v)]))[0]).toMatchObject({ status: 'aplicado' });
    const cancelamento = cancelamentoA(p, v);
    cancelamento.pagamentos_venda = cancelamento.pagamentos_venda.map((pg) => ({
      ...pg,
      estorno: 'devolvido_em_dinheiro',
    }));
    // O dinheiro que o caixa diz ter devolvido sai da gaveta na forma Dinheiro (D24), como em qualquer forma.
    cancelamento.movimentos_caixa = [
      {
        id: uuidv7(),
        sessao_caixa_id: p.sessao,
        ...linhaDoPonto(p),
        tipo: 'estorno_venda',
        forma_pagamento_id: dinheiro,
        valor: v.vendas.total,
        operador_id: operador,
        quem_retira_usuario_id: null,
        quem_retira_nome: null,
        observacao: `Estorno da venda ${v.vendas.numero_exibicao}`,
        inf_adicionais: null,
        ocorrido_em: agora(),
        autorizado_por_id: operador,
        troca_id: null,
      },
    ];
    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamento, 1)]);
    expect(c, JSON.stringify(c)).toMatchObject({ status: 'aplicado' });
    await conferirEstornos(v.vendas.id, ['BAIXA_INTERNA'], 'ESTORNO_BAIXA_INTERNA');
    expect(await saldo(agua)).toBe(10);
    const [mov] = await consultar<{ valor: string }>(
      emp.nomeBanco,
      "select valor::text as valor from movimentos_caixa where sessao_caixa_id = $1 and tipo = 'estorno_venda'",
      [p.sessao],
    );
    expect(mov!.valor).toBe('10.00');
  });
});

describe('recalcular-saldos (F3-B51)', () => {
  it('no fim da suíte, a projeção do estoque e do comodato é idêntica ao razão', async () => {
    const dona = await conectar(emp.nomeBanco);
    try {
      expect(projecaoIdentica(await verificarSaldos(dona))).toBe(true);
    } finally {
      await dona.end();
    }
  });
});
