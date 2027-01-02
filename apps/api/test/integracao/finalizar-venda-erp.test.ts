/**
 * O Finalizar da venda do ERP (Fase 3, F3-B57; ERP 15.4.2/15.4.3; D109, D246, F3-Q39, F3-Q41; README › decisão 284):
 * o combo com alternativa, a ficha técnica e o complemento com baixa e com ficha saem do estoque da loja como
 * `VENDA_ERP`/`BAIXA_INSUMO`; o lote escolhido e o FEFO; o custo, a comissão, os pagamentos aprovados e as parcelas
 * mensais (as datas com fim de mês e bissexto no `finalizar-erp.spec.ts`; aqui, a chave `vendas.gera_datas_parcelamento`
 * desligada e os vencimentos da tela gravados como vieram); a relevância `compra` do cliente em cada loja da venda; o
 * segundo clique e dois Finalizar ao mesmo tempo (um lançamento só); o estoque negativo com `vendas.valida_estoque`
 * ligada (422 com a lista) e desligada (finaliza e abre o alerta); cada forma recusada, o vendedor e o frete
 * obrigatórios, o cliente da forma a prazo e o limite de crédito (F4-B24: recusa acima do disponível e com o cliente
 * bloqueado, passa com a confirmação de quem tem `pessoas.editar_credito`; o resto em `limite-credito.test.ts`); o cancelamento da venda do ERP devolve tudo
 * (`CANC_VENDA_ERP`, os lotes, o combo, a ficha e o complemento) e pede a forma de devolução só do recebido (o que ficou a
 * prazo não se devolve, e a venda só a prazo não pede forma nem emite vale); uma venda do caixa 0 gravada com mais linhas
 * e finalizada com menos (só as vivas no estoque, nos pagamentos, nas parcelas, na listagem por forma e no estorno),
 * finalizada e depois cancelada, em cada relatório (com o mesmo total no Dashboard, no Vendas geral, no Por forma e na
 * Curva ABC; o Caixa "ERP" também no Excel) e fora do Fechamento de caixa; o FEFO do item sem lote, da ficha técnica e
 * do componente do combo só com os lotes vendáveis (F3-B72; D290 (A); decisão 298: o vencido no fuso da loja, o
 * inativo e o excluído ficam fora, a sobra sai sem lote, o cancelamento volta aos mesmos lotes, e o modo `nao_baixar`
 * não divide; a venda do caixa e a Saída do acerto, que não mudam, estão no `lotes-motor.test.ts`); e o
 * `recalcular-saldos` idêntico no fim.
 */
import type { RespostaFinalizarVenda, VendaDetalhe } from '@genesis/shared';
import ExcelJS from 'exceljs';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { projecaoIdentica, verificarSaldos } from '../../src/estoques/recalcular.js';
import { parcelasMensais } from '../../src/vendas/finalizar-erp.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let dona: pg.Client;
let admin: string;
let loja1: string;
let loja2: string;
let estoque1: string;
let estoque2: string;
let un: string;
let kg: string;
let dinheiro: string;
let caderneta: string;
let valeCompra: string;
let avarias: string;
let tef: string;
let pixDinamico: string;
let cliente: string;
let clienteBloqueado: string;
let vendedor: string;
const p = {
  cerveja: '',
  agua: '',
  refri: '',
  salgado: '',
  kit: '',
  farinha: '',
  queijo: '',
  pizza: '',
  lanche: '',
  bacon: '',
  cheddar: '',
  gelo: '',
  complBacon: '',
  complCheddar: '',
};
let posicaoBebida = '';
let alternativaRefri = '';
const lote = { cervejaA: '', cervejaB: '', aguaA: '', aguaB: '' };

const MOTIVO = 'Cliente desistiu da compra no balcão';
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

async function inserir(sql: string, params: unknown[] = []): Promise<string> {
  const [r] = await consultar<{ id: string }>(emp.nomeBanco, `${sql} returning id`, params);
  return r!.id;
}

const produto = (nome: string, preco: string, extras: Record<string, unknown> = {}, unidade = un) => {
  const colunas = ['nome', 'unidade_id', 'preco_venda', ...Object.keys(extras)];
  return inserir(
    `insert into produtos (${colunas.join(', ')}) values (${colunas.map((_, i) => `$${i + 1}`).join(', ')})`,
    [nome, unidade, preco, ...Object.values(extras)],
  );
};

const configurar = (valores: Record<string, unknown>) =>
  amb.http().put('/api/configuracoes').set(bearer(admin)).send({ lojaId: null, valores });

/** Saldo por um acerto de Entrada efetivado agora (com `loteId`, no lote). */
async function entrada(
  itens: Array<{ produto: string; quantidade: string; custo: string; loteId?: string }>,
  estoqueId = estoque1,
) {
  const a = await amb
    .http()
    .post('/api/acertos')
    .set(bearer(admin))
    .send({
      estoqueId,
      tipoAjuste: 'entrada',
      dataContagem: horasAtras(6),
      motivo: 'Saldo inicial',
      itens: itens.map((i) => ({
        produtoId: i.produto,
        quantidade: i.quantidade,
        custoUnitario: i.custo,
        ...(i.loteId ? { loteId: i.loteId } : {}),
      })),
    });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  const r = await amb
    .http()
    .post(`/api/acertos/${a.body.id}/efetivar`)
    .set(bearer(admin))
    .send({ versao: a.body.versao });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

async function rascunho(lojaId = loja1): Promise<VendaDetalhe> {
  const r = await amb.http().post('/api/vendas').set(bearer(admin)).send({ lojaId });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as VendaDetalhe;
}

const finalizar = (id: string, corpo: Record<string, unknown>) =>
  amb.http().post(`/api/vendas/${id}/finalizar`).set(bearer(admin)).send(corpo);

async function finalizarOk(corpo: Record<string, unknown>, lojaId = loja1): Promise<RespostaFinalizarVenda> {
  const v = await rascunho(lojaId);
  const r = await finalizar(v.id, { versao: v.versao, ...corpo });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as RespostaFinalizarVenda;
}

/** O 422 do Finalizar num rascunho novo (a venda continua rascunho e nada é lançado). */
async function recusa(corpo: Record<string, unknown>) {
  const v = await rascunho();
  const r = await finalizar(v.id, { versao: v.versao, ...corpo });
  expect(r.status, JSON.stringify(r.body)).toBe(422);
  const [linha] = await consultar<{ status: string }>(
    emp.nomeBanco,
    'select status from vendas where id = $1',
    [v.id],
  );
  expect(linha!.status).toBe('rascunho');
  expect(await movimentos(v.id)).toEqual([]);
  return r.body as { codigo: string; mensagem: string; detalhes?: Record<string, unknown> };
}

const movimentos = (vendaId: string) =>
  consultar<{ tipo_movimento: string; produto_id: string; quantidade: string; lote_id: string | null }>(
    emp.nomeBanco,
    `select tipo_movimento, produto_id, quantidade::text, lote_id
       from movimentos_estoque where documento_tipo = 'venda' and documento_id = $1 order by seq_lancamento`,
    [vendaId],
  );

async function saldo(produto: string, estoque = estoque1): Promise<number> {
  const [s] = await consultar<{ q: string }>(
    emp.nomeBanco,
    `select coalesce(sum(s.quantidade), 0)::text as q from saldos_estoque s
       join tipos_estoque t on t.id = s.tipo_estoque_id and t.padrao
      where s.estoque_id = $1 and s.produto_id = $2`,
    [estoque, produto],
  );
  return Number(s!.q);
}

async function saldoLote(loteId: string): Promise<number> {
  const [s] = await consultar<{ q: string }>(
    emp.nomeBanco,
    'select coalesce(sum(quantidade), 0)::text as q from saldos_lote where lote_id = $1',
    [loteId],
  );
  return Number(s!.q);
}

const cancelar = (vendaId: string, corpo: Record<string, unknown> = {}) =>
  amb
    .http()
    .post(`/api/vendas/${vendaId}/cancelar`)
    .set(bearer(admin))
    .send({ motivo: MOTIVO, ...corpo });

async function relatorio(rota: string, query: Record<string, string>) {
  const r = await amb.http().get(rota).query(query).set(bearer(admin));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  dona = await conectar(emp.nomeBanco);
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Relatorios');
  for (const l of [loja1, loja2])
    await consultar(emp.nomeBanco, 'insert into caixas (loja_id, numero, sistema) values ($1, 0, true)', [l]);
  [{ id: estoque1 }, { id: estoque2 }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'select estoque_id as id from lojas where id = any($1::uuid[]) order by codigo',
    [[loja1, loja2]],
  )) as [{ id: string }, { id: string }];
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  const idVendedor = await criarUsuario(emp.nomeBanco, {
    login: 'vendedor_b57',
    perfil: 'vendedor',
    nome: 'Ana B57',
  });
  await consultar(emp.nomeBanco, 'update usuarios set vendedor = true, comissao_pct = 5 where id = $1', [
    idVendedor,
  ]);
  vendedor = idVendedor;

  const unidade = async (sigla: string) =>
    (
      await consultar<{ id: string }>(
        emp.nomeBanco,
        'select id from unidades_medida where sigla = $1 and excluido_em is null',
        [sigla],
      )
    )[0]!.id;
  un = await unidade('UN');
  kg = await unidade('KG');
  const forma = async (descricao: string) =>
    (
      await consultar<{ id: string }>(
        emp.nomeBanco,
        'select id from formas_pagamento where descricao = $1 and excluido_em is null',
        [descricao],
      )
    )[0]!.id;
  dinheiro = await forma('Dinheiro');
  caderneta = await forma('Caderneta');
  valeCompra = await forma('Vale Compra');
  avarias = await forma('Avarias');
  // A baixa interna do seed nasce inativa: ativa, para a recusa ser a da venda do ERP (não a da forma inativa).
  await consultar(emp.nomeBanco, 'update formas_pagamento set ativa = true where id = $1', [avarias]);
  tef = await inserir(
    `insert into formas_pagamento (descricao, tipo_forma, meio_pagamento_fiscal, integracao)
     values ('Cartão TEF B57', 'cartao_credito', '03', 'tef')`,
  );
  pixDinamico = await inserir(
    `insert into formas_pagamento (descricao, tipo_forma, meio_pagamento_fiscal, integracao)
     values ('PIX dinâmico B57', 'pix', '17', 'pix_dinamico')`,
  );
  for (const f of [tef, pixDinamico])
    await consultar(
      emp.nomeBanco,
      'insert into formas_pagamento_lojas (forma_pagamento_id, loja_id) values ($1, null)',
      [f],
    );
  cliente = await inserir(
    "insert into pessoas (nome, tipo, limite_compras) values ('Cliente B57', 'PF', 50)",
  );
  clienteBloqueado = await inserir(
    "insert into pessoas (nome, tipo, limite_compras, bloqueada_credito) values ('Cliente Bloqueado B57', 'PF', 1000, true)",
  );

  p.cerveja = await produto('CERVEJA LATA B57', '5.00');
  p.agua = await produto('AGUA B57', '3.00');
  p.refri = await produto('REFRI LATA B57', '4.00');
  p.salgado = await produto('SALGADINHO B57', '8.00');
  p.kit = await produto('COMBO B57', '20.00', { tipo: 'kit' });
  p.farinha = await produto('FARINHA B57', '0', { tipo: 'materia_prima' }, kg);
  p.queijo = await produto('QUEIJO B57', '0', { tipo: 'materia_prima' }, kg);
  p.pizza = await produto('PIZZA B57', '40.00', { tipo: 'produzido', usa_ficha_tecnica: true });
  p.lanche = await produto('LANCHE B57', '15.00', { tipo: 'com_complementos' });
  p.bacon = await produto('BACON B57', '0');
  p.cheddar = await produto('CHEDDAR CASEIRO B57', '0', { tipo: 'produzido', usa_ficha_tecnica: true });
  p.gelo = await produto('GELO B57', '10.00');

  // O combo: a posição Bebida (2 cervejas, troca pelo refri com acréscimo de R$ 1,00) e o salgadinho.
  posicaoBebida = await inserir(
    `insert into produtos_componentes (produto_id, tipo, componente_id, quantidade, rotulo_posicao, permite_substituicao, ordem)
     values ($1, 'kit', $2, 2, 'Bebida', true, 1)`,
    [p.kit, p.cerveja],
  );
  await inserir(
    `insert into produtos_componentes (produto_id, tipo, componente_id, quantidade, ordem) values ($1, 'kit', $2, 1, 2)`,
    [p.kit, p.salgado],
  );
  alternativaRefri = await inserir(
    `insert into produtos_componentes_alternativas (componente_id, produto_id, acrescimo, ordem) values ($1, $2, 1.00, 1)`,
    [posicaoBebida, p.refri],
  );
  // As fichas técnicas: a pizza (300 g de farinha; 200 g de queijo com 10% de perda) e o cheddar (50 g de queijo).
  for (const [produtoId, insumo, quantidade, perda] of [
    [p.pizza, p.farinha, '0.300', '0'],
    [p.pizza, p.queijo, '0.200', '10'],
    [p.cheddar, p.queijo, '0.050', '0'],
  ] as const)
    await inserir(
      `insert into produtos_componentes (produto_id, tipo, componente_id, quantidade, perda_pct) values ($1, 'ficha_tecnica', $2, $3, $4)`,
      [produtoId, insumo, quantidade, perda],
    );
  // O lanche: o Bacon baixa 2 do produto vinculado; o Cheddar é um Produzido (baixa a ficha dele).
  const grupo = await inserir(
    `insert into produtos_grupos_complementos (produto_id, nome, minimo, maximo) values ($1, 'Adicionais', 0, 3)`,
    [p.lanche],
  );
  p.complBacon = await inserir(
    `insert into produtos_complementos (grupo_id, descricao, preco_adicional, produto_id, baixa_estoque, quantidade_baixa, ordem)
     values ($1, 'Bacon', 3.00, $2, true, 2, 1)`,
    [grupo, p.bacon],
  );
  p.complCheddar = await inserir(
    `insert into produtos_complementos (grupo_id, descricao, preco_adicional, produto_id, baixa_estoque, quantidade_baixa, ordem)
     values ($1, 'Cheddar', 2.00, $2, true, 1, 2)`,
    [grupo, p.cheddar],
  );
  // Os lotes (MD 3.6.9): a cerveja com dois (a venda escolhe o B) e a água com dois (o FEFO tira do A primeiro).
  lote.cervejaA = await inserir(
    "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'CA-1', '2027-01-31')",
    [p.cerveja],
  );
  lote.cervejaB = await inserir(
    "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'CB-2', '2027-06-30')",
    [p.cerveja],
  );
  lote.aguaA = await inserir(
    "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'AA-1', '2027-02-01')",
    [p.agua],
  );
  lote.aguaB = await inserir(
    "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'AB-2', '2027-05-01')",
    [p.agua],
  );

  await entrada([
    { produto: p.cerveja, quantidade: '10', custo: '2.00', loteId: lote.cervejaA },
    { produto: p.cerveja, quantidade: '10', custo: '2.00', loteId: lote.cervejaB },
    { produto: p.agua, quantidade: '2', custo: '1.00', loteId: lote.aguaA },
    { produto: p.agua, quantidade: '10', custo: '1.00', loteId: lote.aguaB },
    { produto: p.refri, quantidade: '50', custo: '1.50' },
    { produto: p.salgado, quantidade: '20', custo: '3.00' },
    { produto: p.farinha, quantidade: '10', custo: '4.00' },
    { produto: p.queijo, quantidade: '10', custo: '30.00' },
    { produto: p.lanche, quantidade: '10', custo: '5.00' },
    { produto: p.bacon, quantidade: '20', custo: '1.00' },
  ]);
  await entrada(
    [
      { produto: p.refri, quantidade: '10', custo: '1.50' },
      { produto: p.salgado, quantidade: '10', custo: '3.00' },
    ],
    estoque2,
  );
}, 120_000);

afterAll(async () => {
  await dona?.end();
  await amb?.fechar();
});

describe('Finalizar: estoque, custo, comissão, pagamentos e o segundo clique', () => {
  let vendaId = '';

  it('combo com alternativa, ficha, complemento, lote escolhido e FEFO; parcelas; o limite com a confirmação', async () => {
    const r = await finalizarOk({
      clienteId: cliente,
      vendedorId: vendedor,
      itens: [
        { produtoId: p.cerveja, quantidade: '3', loteId: lote.cervejaB },
        { produtoId: p.agua, quantidade: '4' },
        {
          produtoId: p.kit,
          quantidade: '1',
          combo: [{ componenteId: posicaoBebida, alternativaId: alternativaRefri }],
        },
        { produtoId: p.pizza, quantidade: '2' },
        { produtoId: p.lanche, quantidade: '2', complementos: [p.complBacon, p.complCheddar] },
      ],
      // 15,00 + 12,00 + 21,00 (combo com o acréscimo) + 80,00 + 2 × (15,00 + 3,00 + 2,00) = 168,00.
      pagamentos: [
        { formaPagamentoId: dinheiro, valor: '68.00' },
        { formaPagamentoId: caderneta, valor: '100.00', parcelas: 2 },
      ],
      // F4-B24: 100,00 a prazo passa do disponível (50,00); o admin (Master) finaliza com a confirmação.
      confirmarLimite: true,
    });
    vendaId = r.id;
    expect(r).toMatchObject({ status: 'finalizada', total: '168.00', jaFinalizada: false, numeroCaixa: 0 });
    // O valor a prazo (100,00) passa do disponível do cliente (50,00): passou com a confirmação, e o aviso registra.
    expect(r.avisos).toEqual([{ codigo: 'limite_credito', mensagem: expect.stringContaining('R$ 50,00') }]);
    expect(r.avisos[0]!.mensagem).toContain('finalizada com a sua confirmação');
    const [v] = await consultar<{
      dia: string;
      finalizada_em: Date | null;
      custo_total: string;
      atualizado_por_id: string;
    }>(
      emp.nomeBanco,
      'select dia_operacional::text as dia, finalizada_em, custo_total::text, atualizado_por_id from vendas where id = $1',
      [vendaId],
    );
    expect(v!.finalizada_em).not.toBeNull();
    expect(v!.dia).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // As saídas: o lote B da cerveja, o FEFO da água (2 do lote A, que vence antes, e 2 do B), o combo pelos
    // componentes (2 refris pela alternativa, 1 salgadinho), a ficha da pizza (0,600 de farinha; 0,440 de queijo com
    // a perda), o lanche, o Bacon (2 × 2) e a ficha do Cheddar (2 × 0,050).
    const mov = await movimentos(vendaId);
    const resumo = mov.map((m) => [m.tipo_movimento, m.produto_id, m.quantidade, m.lote_id]);
    expect(resumo).toEqual(
      expect.arrayContaining([
        ['VENDA_ERP', p.cerveja, '-3.000', lote.cervejaB],
        ['VENDA_ERP', p.agua, '-2.000', lote.aguaA],
        ['VENDA_ERP', p.agua, '-2.000', lote.aguaB],
        ['VENDA_ERP', p.refri, '-2.000', null],
        ['VENDA_ERP', p.salgado, '-1.000', null],
        ['BAIXA_INSUMO', p.farinha, '-0.600', null],
        ['BAIXA_INSUMO', p.queijo, '-0.440', null],
        ['VENDA_ERP', p.lanche, '-2.000', null],
        ['VENDA_ERP', p.bacon, '-4.000', null],
        ['BAIXA_INSUMO', p.queijo, '-0.100', null],
      ]),
    );
    expect(mov).toHaveLength(10);
    // Nenhuma saída do kit, da pizza nem do cheddar (sem saldo próprio).
    expect(mov.some((m) => [p.kit, p.pizza, p.cheddar].includes(m.produto_id))).toBe(false);
    expect([await saldoLote(lote.cervejaA), await saldoLote(lote.cervejaB)]).toEqual([10, 7]);
    expect([await saldoLote(lote.aguaA), await saldoLote(lote.aguaB)]).toEqual([0, 8]);
    expect(await saldo(p.queijo)).toBeCloseTo(9.46, 3);
    // Sem terminal e sem evento: a origem é o usuário do ERP.
    const [origem] = await consultar<{ sem: boolean }>(
      emp.nomeBanco,
      `select bool_and(terminal_id is null and evento_id is null and usuario_id is not null) as sem
         from movimentos_estoque where documento_tipo = 'venda' and documento_id = $1`,
      [vendaId],
    );
    expect(origem!.sem).toBe(true);

    // Custo e comissão prevista (5% do vendedor) nas linhas.
    const itens = await consultar<{
      produto_id: string;
      custo_unitario: string | null;
      valor_comissao: string;
    }>(
      emp.nomeBanco,
      `select produto_id, custo_unitario::text, valor_comissao::text from itens_venda
        where venda_id = $1 and excluido_em is null order by sequencia`,
      [vendaId],
    );
    expect(itens.every((i) => i.custo_unitario !== null)).toBe(true);
    expect(itens.find((i) => i.produto_id === p.cerveja)).toMatchObject({
      custo_unitario: '2.0000',
      valor_comissao: '0.75',
    });
    expect(Number(v!.custo_total)).toBeGreaterThan(0);

    // Os pagamentos aprovados; a Caderneta em 2 parcelas mensais (gera_datas_parcelamento, padrão ligado).
    const pags = await consultar<{ status: string; forma: string; vencimentos: string | null }>(
      emp.nomeBanco,
      `select pv.status, pv.forma_pagamento_id as forma,
              (select string_agg(pa.numero || ':' || pa.vencimento::text || ':' || pa.valor::text, ',' order by pa.numero)
                 from parcelas_venda pa where pa.pagamento_venda_id = pv.id and pa.excluido_em is null) as vencimentos
         from pagamentos_venda pv where pv.venda_id = $1 and pv.excluido_em is null order by pv.sequencia`,
      [vendaId],
    );
    // As datas pela regra que o `finalizar-erp.spec.ts` confere com datas fixas (fim de mês, bissexto, centavos);
    // aqui, a gravação e, à parte, o mês seguinte e o outro, com o dia até o da venda.
    const esperadas = parcelasMensais(v!.dia, '100.00', 2);
    expect(pags).toEqual([
      { status: 'aprovado', forma: dinheiro, vencimentos: null },
      {
        status: 'aprovado',
        forma: caderneta,
        vencimentos: esperadas.map((pa) => `${pa.numero}:${pa.vencimento}:${pa.valor}`).join(','),
      },
    ]);
    const [ano, mesVenda, diaVenda] = v!.dia.split('-').map(Number) as [number, number, number];
    for (const [n, pa] of esperadas.entries()) {
      const [a, m, d] = pa.vencimento.split('-').map(Number) as [number, number, number];
      expect((a - ano) * 12 + (m - mesVenda)).toBe(n + 1);
      expect(d).toBeLessThanOrEqual(diaVenda);
    }

    // MD 3.5.4: a relevância `compra` do cliente na loja da venda (desce a todos os caixas dela no fluxo `pessoas`),
    // e a pessoa tocada depois dela (versão maior: o PDV aplica em ordem).
    const relev = await consultar<{ loja_id: string; tocada: boolean; agora: boolean }>(
      emp.nomeBanco,
      `select r.loja_id, p.versao > r.versao as tocada, r.ultima_ocorrencia_em > now() - interval '5 minutes' as agora
         from pessoas_relevancia_loja r join pessoas p on p.id = r.pessoa_id
        where r.pessoa_id = $1 and r.motivo = 'compra' and r.excluido_em is null`,
      [cliente],
    );
    expect(relev).toEqual([{ loja_id: loja1, tocada: true, agora: true }]);

    // A auditoria `efetivar` com o resumo e a relevância criada; o detalhe da venda finalizada.
    const [aud] = await consultar<{ descricao: string; depois: Record<string, unknown> }>(
      emp.nomeBanco,
      "select descricao, depois from auditoria where entidade = 'vendas' and acao = 'efetivar' and registro_id = $1",
      [vendaId],
    );
    expect(aud!.descricao).toBe(`Venda ${r.numeroExibicao} finalizada no ERP: R$ 168,00`);
    expect(aud!.depois).toMatchObject({
      status: 'finalizada',
      dia_operacional: v!.dia,
      avisos: ['limite_credito'],
      relevancia_compra: 'criada',
    });
    // F4-B24: a passagem acima do limite tem a auditoria própria (`liberacao`), com o crédito de antes da venda.
    const [lib] = await consultar<{ localizacao: string; depois: Record<string, unknown> }>(
      emp.nomeBanco,
      "select localizacao, depois from auditoria where entidade = 'vendas' and acao = 'liberacao' and registro_id = $1",
      [vendaId],
    );
    expect(lib).toMatchObject({
      localizacao: 'Vendas › Venda › Vender assim mesmo',
      depois: {
        acao: 'limite_credito',
        pessoa_id: cliente,
        motivo: 'limite',
        limite: '50.00',
        disponivel: '50.00',
        a_prazo: '100.00',
      },
    });
    const det = await amb.http().get(`/api/vendas/${vendaId}`).set(bearer(admin));
    expect(det.status).toBe(200);
    // O formulário do rascunho só vem no rascunho (a tela reabre para editar): na finalizada, nulo.
    expect(det.body).toMatchObject({
      status: 'finalizada',
      diaOperacional: v!.dia,
      formularioRascunho: null,
    });
  });

  it('o segundo clique devolve a venda como está, sem lançar de novo (o corpo é ignorado)', async () => {
    const antes = await movimentos(vendaId);
    const r = await finalizar(vendaId, { versao: 0, itens: [] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'finalizada', jaFinalizada: true, avisos: [], total: '168.00' });
    expect(await movimentos(vendaId)).toEqual(antes);
  });

  it('cancelar a venda do ERP devolve tudo (lote, combo, ficha, complemento) e pede a forma de devolução', async () => {
    const pr = await amb.http().get(`/api/vendas/${vendaId}/cancelamento`).set(bearer(admin));
    expect(pr.status, JSON.stringify(pr.body)).toBe(200);
    // Mista: os R$ 100,00 da Caderneta nunca foram recebidos (sem contas a receber até a Fase 4); devolve só os
    // R$ 68,00 do dinheiro.
    expect(pr.body).toMatchObject({
      podeCancelar: true,
      bloqueio: null,
      exigeFormaDevolucao: true,
      valorADevolver: '68.00',
    });
    const sem = await cancelar(vendaId);
    expect(sem.status, JSON.stringify(sem.body)).toBe(422);
    expect(sem.body.campos).toHaveProperty('formaDevolucao');
    const r = await cancelar(vendaId, { formaDevolucao: 'dinheiro_cofre' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'cancelada', formaDevolucaoCancelamento: 'dinheiro_cofre' });

    const mov = await movimentos(vendaId);
    const saidas = mov.filter(
      (m) => m.tipo_movimento !== 'CANC_VENDA_ERP' && m.tipo_movimento !== 'ESTORNO_BAIXA_INSUMO',
    );
    const estornos = mov.filter((m) => !saidas.includes(m));
    expect(estornos).toHaveLength(saidas.length);
    expect(estornos.filter((m) => m.tipo_movimento === 'CANC_VENDA_ERP')).toHaveLength(
      saidas.filter((m) => m.tipo_movimento === 'VENDA_ERP').length,
    );
    // Cada saída volta no mesmo lote.
    for (const s of saidas)
      expect(
        estornos.some(
          (e) =>
            e.produto_id === s.produto_id &&
            e.lote_id === s.lote_id &&
            Number(e.quantidade) === -Number(s.quantidade),
        ),
      ).toBe(true);
    expect([await saldoLote(lote.cervejaA), await saldoLote(lote.cervejaB)]).toEqual([10, 10]);
    expect([await saldoLote(lote.aguaA), await saldoLote(lote.aguaB)]).toEqual([2, 10]);
    expect(await saldo(p.queijo)).toBe(10);
    expect(await saldo(p.farinha)).toBe(10);
    expect(await saldo(p.bacon)).toBe(20);
    expect(await saldo(p.refri)).toBe(50);
    expect(await saldo(p.salgado)).toBe(20);
    expect(await saldo(p.lanche)).toBe(10);

    const [aud] = await consultar<{ descricao: string; depois: Record<string, unknown> }>(
      emp.nomeBanco,
      "select descricao, depois from auditoria where entidade = 'vendas' and acao = 'cancelar' and registro_id = $1",
      [vendaId],
    );
    expect(aud!.descricao).toContain('do ERP');
    expect(aud!.descricao).toContain('R$ 100,00 a prazo não recebidos');
    expect(aud!.depois).toMatchObject({
      valor_a_devolver: '68.00',
      valor_a_prazo: '100.00',
      pendente_fase_4: { forma_devolucao: 'dinheiro_cofre', valor: '68.00' },
    });
    // A venda do ERP não tem caixa que leia o status da nuvem.
    expect(
      await consultar(emp.nomeBanco, 'select 1 from vendas_status_pdv where id = $1', [vendaId]),
    ).toEqual([]);
  });
});

describe('Finalizar: dois ao mesmo tempo', () => {
  it('um lança, o outro volta `jaFinalizada`; um só lançamento', async () => {
    const v = await rascunho();
    const corpo = {
      versao: v.versao,
      itens: [{ produtoId: p.refri, quantidade: '1' }],
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '4.00' }],
    };
    const dois = await Promise.all([finalizar(v.id, corpo), finalizar(v.id, corpo)]);
    expect(dois.map((r) => r.status)).toEqual([200, 200]);
    expect(dois.map((r) => (r.body as RespostaFinalizarVenda).jaFinalizada).sort()).toEqual([false, true]);
    expect(await movimentos(v.id)).toEqual([
      { tipo_movimento: 'VENDA_ERP', produto_id: p.refri, quantidade: '-1.000', lote_id: null },
    ]);
  });
});

describe('Finalizar: o estoque negativo (D109 = F3-Q39)', () => {
  // Funções: os ids nascem no `beforeAll`, depois da coleta dos testes.
  const corpo = () => ({
    itens: [
      { produtoId: p.gelo, quantidade: '2' },
      { produtoId: p.refri, quantidade: '1' },
    ],
    pagamentos: [{ formaPagamentoId: dinheiro, valor: '24.00' }],
  });

  it('com `vendas.valida_estoque`: 422 com a lista do que falta, nada lançado', async () => {
    expect((await configurar({ 'vendas.valida_estoque': true })).status).toBe(200);
    try {
      const b = await recusa(corpo());
      expect(b.detalhes).toEqual({
        codigo: 'sem_estoque',
        itens: [{ produtoId: p.gelo, variacaoId: null, produto: 'GELO B57', falta: '2.000' }],
      });
      expect(b.mensagem).toContain('GELO B57');
      expect(await saldo(p.gelo)).toBe(0);
    } finally {
      await configurar({ 'vendas.valida_estoque': false });
    }
  });

  it('sem a chave: finaliza, o saldo fica negativo e abre o alerta ESTOQUE_NEGATIVO', async () => {
    const r = await finalizarOk(corpo());
    expect(r.status).toBe('finalizada');
    expect(await saldo(p.gelo)).toBe(-2);
    const alertas = await consultar<{ mensagem: string }>(
      emp.nomeBanco,
      "select mensagem from alertas where tipo = 'ESTOQUE_NEGATIVO' and registro_id = $1",
      [p.gelo],
    );
    expect(alertas).toHaveLength(1);
    expect(alertas[0]!.mensagem).toContain('venda do ERP');
    const [aud] = await consultar<{ depois: Record<string, unknown> }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'vendas' and acao = 'efetivar' and registro_id = $1",
      [r.id],
    );
    expect(aud!.depois).toMatchObject({ estoque_negativo: 1 });
  });
});

describe('Finalizar: as recusas e o aviso', () => {
  const um = () => ({ itens: [{ produtoId: p.refri, quantidade: '1' }] });

  it('sem itens e pagamentos diferentes do total', async () => {
    expect((await recusa({})).detalhes).toMatchObject({ codigo: 'sem_itens' });
    expect(
      (await recusa({ ...um(), pagamentos: [{ formaPagamentoId: dinheiro, valor: '5.00' }] })).detalhes,
    ).toMatchObject({ codigo: 'pagamentos_diferentes_do_total', pago: '5.00', total: '4.00' });
    expect((await recusa(um())).detalhes).toMatchObject({ codigo: 'pagamentos_diferentes_do_total' });
  });

  it('cada forma fora da venda do ERP (vale, baixa interna, TEF, PIX dinâmico) é recusada', async () => {
    for (const forma of [valeCompra, avarias, tef, pixDinamico]) {
      const b = await recusa({ ...um(), pagamentos: [{ formaPagamentoId: forma, valor: '4.00' }] });
      expect(b.mensagem).toContain('é só do caixa');
    }
  });

  it('a forma a prazo exige o cliente', async () => {
    const b = await recusa({ ...um(), pagamentos: [{ formaPagamentoId: caderneta, valor: '4.00' }] });
    expect(b.detalhes).toMatchObject({ codigo: 'forma_exige_cliente', pagamento: 1 });
  });

  it('o vendedor e a modalidade do frete obrigatórios pelas chaves', async () => {
    const pago = { ...um(), pagamentos: [{ formaPagamentoId: dinheiro, valor: '4.00' }] };
    expect((await configurar({ 'pdv.forca_escolha_vendedor': true })).status).toBe(200);
    try {
      expect((await recusa(pago)).detalhes).toMatchObject({ codigo: 'vendedor_obrigatorio' });
      expect((await finalizarOk({ ...pago, vendedorId: vendedor })).status).toBe('finalizada');
    } finally {
      await configurar({ 'pdv.forca_escolha_vendedor': false });
    }
    expect((await configurar({ 'vendas.exige_tipo_frete': true })).status).toBe(200);
    try {
      expect((await recusa(pago)).detalhes).toMatchObject({ codigo: 'frete_obrigatorio' });
      expect((await finalizarOk({ ...pago, complementos: { freteModalidade: '9' } })).status).toBe(
        'finalizada',
      );
    } finally {
      await configurar({ 'vendas.exige_tipo_frete': false });
    }
  });

  it('o limite de crédito (F4-B24): o cliente bloqueado e o valor acima do disponível recusam; a confirmação passa', async () => {
    const aPrazo = (clienteId: string, valor: string) => ({
      clienteId,
      itens: [{ produtoId: p.refri, quantidade: String(Number(valor) / 4) }],
      pagamentos: [{ formaPagamentoId: caderneta, valor }],
    });
    // O bloqueio do cadastro recusa mesmo dentro do limite (ERP 7.2: o bloqueio impede a venda a prazo).
    const bloqueado = await recusa(aPrazo(clienteBloqueado, '4.00'));
    expect(bloqueado.mensagem).toContain('bloqueado para o crédito');
    expect(bloqueado.detalhes).toMatchObject({
      codigo: 'limite_credito_excedido',
      podeLiberar: true,
      credito: { motivo: 'manual', limite: '1000.00', aPrazo: '4.00' },
    });
    const acima = await recusa(aPrazo(cliente, '52.00'));
    expect(acima.detalhes).toMatchObject({
      codigo: 'limite_credito_excedido',
      credito: {
        motivo: 'limite',
        limite: '50.00',
        saldoAberto: '0.00',
        disponivel: '50.00',
        aPrazo: '52.00',
      },
    });
    const confirmado = await finalizarOk({ ...aPrazo(clienteBloqueado, '4.00'), confirmarLimite: true });
    expect(confirmado.status).toBe('finalizada');
    expect(confirmado.avisos).toEqual([
      { codigo: 'limite_credito', mensagem: expect.stringContaining('bloqueado para o crédito') },
    ]);
    // Dentro do disponível: nenhum aviso, e a confirmação sobrando não audita liberação nenhuma.
    const dentro = await finalizarOk({ ...aPrazo(cliente, '8.00'), confirmarLimite: true });
    expect(dentro.avisos).toEqual([]);
    const lib = await consultar(
      emp.nomeBanco,
      "select 1 from auditoria where entidade = 'vendas' and acao = 'liberacao' and registro_id = $1",
      [dentro.id],
    );
    expect(lib).toEqual([]);
  });
});

describe('Finalizar: as parcelas da forma a prazo', () => {
  const parcelasDa = (vendaId: string) =>
    consultar<{ numero: number; vencimento: string; valor: string }>(
      emp.nomeBanco,
      `select pa.numero, pa.vencimento::text as vencimento, pa.valor::text as valor
         from parcelas_venda pa join pagamentos_venda pg on pg.id = pa.pagamento_venda_id
        where pg.venda_id = $1 and pa.excluido_em is null and pg.excluido_em is null order by pa.numero`,
      [vendaId],
    );
  const aPrazo = (extra: Record<string, unknown> = {}) => ({
    clienteId: cliente,
    itens: [{ produtoId: p.refri, quantidade: '2' }],
    pagamentos: [{ formaPagamentoId: caderneta, valor: '8.00', parcelas: 3, ...extra }],
  });

  it('com `vendas.gera_datas_parcelamento` desligada, a forma a prazo sem vencimentos fica sem parcelas', async () => {
    expect((await configurar({ 'vendas.gera_datas_parcelamento': false })).status).toBe(200);
    try {
      const r = await finalizarOk(aPrazo());
      expect(r.status).toBe('finalizada');
      expect(await parcelasDa(r.id)).toEqual([]);
    } finally {
      await configurar({ 'vendas.gera_datas_parcelamento': true });
    }
  });

  it('com a chave ligada, os vencimentos que vêm da tela ficam como vieram (o servidor não os refaz)', async () => {
    const vencimentos = [
      { vencimento: '2027-05-05', valor: '2.00' },
      { vencimento: '2027-05-20', valor: '3.00' },
      { vencimento: '2027-07-01', valor: '3.00' },
    ];
    const r = await finalizarOk(aPrazo({ vencimentos }));
    expect(await parcelasDa(r.id)).toEqual(vencimentos.map((v, i) => ({ numero: i + 1, ...v })));
    // Sem os vencimentos, os mensais com a sobra dos centavos na primeira (8,00 em 3 = 2,68 + 2,66 + 2,66).
    const sem = await finalizarOk(aPrazo());
    expect((await parcelasDa(sem.id)).map((pa) => pa.valor)).toEqual(['2.68', '2.66', '2.66']);
  });
});

describe('cancelar a venda do ERP só a prazo', () => {
  it('nada a devolver: não pede a forma nem emite vale (o crediário nunca foi recebido)', async () => {
    const r = await finalizarOk({
      clienteId: cliente,
      itens: [{ produtoId: p.refri, quantidade: '2' }],
      pagamentos: [{ formaPagamentoId: caderneta, valor: '8.00', parcelas: 2 }],
    });
    const pr = await amb.http().get(`/api/vendas/${r.id}/cancelamento`).set(bearer(admin));
    expect(pr.status, JSON.stringify(pr.body)).toBe(200);
    expect(pr.body).toMatchObject({
      podeCancelar: true,
      exigeFormaDevolucao: false,
      valorADevolver: '0.00',
      vale: null,
    });
    const [{ n: valesAntes }] = (await consultar<{ n: number }>(
      emp.nomeBanco,
      'select count(*)::int as n from vales',
    )) as [{ n: number }];
    // Mesmo pedindo o vale, a venda que não pede forma não emite nada (a forma é ignorada).
    const c = await cancelar(r.id, { formaDevolucao: 'vale' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body).toMatchObject({ status: 'cancelada', formaDevolucaoCancelamento: null });
    const [{ n: valesDepois }] = (await consultar<{ n: number }>(
      emp.nomeBanco,
      'select count(*)::int as n from vales',
    )) as [{ n: number }];
    expect(valesDepois).toBe(valesAntes);
    const [aud] = await consultar<{ depois: Record<string, unknown> }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'vendas' and acao = 'cancelar' and registro_id = $1",
      [r.id],
    );
    expect(aud!.depois).toMatchObject({
      forma_devolucao: null,
      valor_a_devolver: '0.00',
      valor_a_prazo: '8.00',
      pendente_fase_4: { forma_devolucao: null, valor: null },
    });
    expect(await saldo(p.refri)).toBeGreaterThan(0);
  });
});

describe('a venda do caixa 0 nos relatórios (finalizada e depois cancelada)', () => {
  let venda: RespostaFinalizarVenda;
  let dia = '';
  const filtro = (extra: Record<string, string> = {}) => ({
    dataInicial: dia,
    dataFinal: dia,
    lojaIds: loja2,
    ...extra,
  });

  // A venda passa pelo fluxo normal da tela (F3-B56 → F3-B57): grava (`PUT`) com 3 itens e dois pagamentos (a
  // Caderneta na posição 1, com as datas da tela) e finaliza com menos (o gelo e a Caderneta tirados). O rascunho
  // reaproveita as posições: o 3º item, a 2ª posição de pagamento e as parcelas da 1ª ficam com `excluido_em`, e só
  // as linhas vivas contam no estoque, nos pagamentos, nos relatórios, no cancelamento e nos filtros da listagem.
  beforeAll(async () => {
    const v = await rascunho(loja2);
    const gravado = await amb
      .http()
      .put(`/api/vendas/${v.id}`)
      .set(bearer(admin))
      .send({
        versao: v.versao,
        clienteId: cliente,
        itens: [
          { produtoId: p.refri, quantidade: '2' },
          { produtoId: p.salgado, quantidade: '1' },
          { produtoId: p.gelo, quantidade: '1' },
        ],
        pagamentos: [
          {
            formaPagamentoId: caderneta,
            valor: '10.00',
            parcelas: 2,
            vencimentos: [
              { vencimento: '2027-05-05', valor: '5.00' },
              { vencimento: '2027-06-05', valor: '5.00' },
            ],
          },
          { formaPagamentoId: dinheiro, valor: '16.00' },
        ],
      });
    expect(gravado.status, JSON.stringify(gravado.body)).toBe(200);
    expect(gravado.body).toMatchObject({ total: '26.00' });
    const r = await finalizar(v.id, {
      versao: (gravado.body as VendaDetalhe).versao,
      clienteId: cliente,
      itens: [
        { produtoId: p.refri, quantidade: '2' },
        { produtoId: p.salgado, quantidade: '1' },
      ],
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '16.00' }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    venda = r.body as RespostaFinalizarVenda;
    dia = venda.diaOperacional!;
  });

  it('só as linhas vivas: o estoque, os pagamentos aprovados, as parcelas e a listagem por forma', async () => {
    expect(venda).toMatchObject({ status: 'finalizada', total: '16.00' });
    // As saídas só das linhas vivas (o gelo tirado não sai, e não abre estoque negativo).
    expect((await movimentos(venda.id)).map((m) => [m.tipo_movimento, m.produto_id, m.quantidade])).toEqual(
      expect.arrayContaining([
        ['VENDA_ERP', p.refri, '-2.000'],
        ['VENDA_ERP', p.salgado, '-1.000'],
      ]),
    );
    expect(await movimentos(venda.id)).toHaveLength(2);
    expect(await saldo(p.gelo, estoque2)).toBe(0);
    // O 3º item ficou excluído; o pagamento tirado (a 2ª posição) não virou `aprovado`; a posição 1, que era a
    // Caderneta, agora é o Dinheiro, e as parcelas dela continuam excluídas (o Dinheiro não gera parcelas).
    const itens = await consultar<{ produto_id: string; vivo: boolean }>(
      emp.nomeBanco,
      'select produto_id, excluido_em is null as vivo from itens_venda where venda_id = $1 order by sequencia',
      [venda.id],
    );
    expect(itens).toEqual([
      { produto_id: p.refri, vivo: true },
      { produto_id: p.salgado, vivo: true },
      { produto_id: p.gelo, vivo: false },
    ]);
    const pags = await consultar<{ sequencia: number; forma: string; status: string; vivo: boolean }>(
      emp.nomeBanco,
      `select sequencia, forma_pagamento_id as forma, status, excluido_em is null as vivo
         from pagamentos_venda where venda_id = $1 order by sequencia`,
      [venda.id],
    );
    expect(pags).toEqual([
      { sequencia: 1, forma: dinheiro, status: 'aprovado', vivo: true },
      { sequencia: 2, forma: dinheiro, status: 'pendente', vivo: false },
    ]);
    const parcelas = await consultar<{ vivas: number; excluidas: number }>(
      emp.nomeBanco,
      `select count(*) filter (where pa.excluido_em is null)::int as vivas,
              count(*) filter (where pa.excluido_em is not null)::int as excluidas
         from parcelas_venda pa join pagamentos_venda pg on pg.id = pa.pagamento_venda_id where pg.venda_id = $1`,
      [venda.id],
    );
    expect(parcelas).toEqual([{ vivas: 0, excluidas: 2 }]);
    // A listagem pela forma: a Caderneta tirada não traz a venda; o Dinheiro, sim.
    const pelaForma = async (forma: string) => {
      const l = await amb
        .http()
        .get('/api/vendas')
        .query({ lojaId: loja2, dataInicial: dia, dataFinal: dia, formaPagamentoId: forma })
        .set(bearer(admin));
      expect(l.status, JSON.stringify(l.body)).toBe(200);
      return (l.body.itens as Array<{ id: string }>).map((i) => i.id);
    };
    expect(await pelaForma(caderneta)).toEqual([]);
    expect(await pelaForma(dinheiro)).toEqual([venda.id]);
    // O Por forma de pagamento só com o Dinheiro, e os Produtos vendidos sem o gelo.
    const forma = await relatorio('/api/relatorios/vendas-forma-pagamento', filtro());
    expect(JSON.stringify(forma)).not.toContain(caderneta);
    const vendidos = await relatorio('/api/relatorios/produtos-vendidos', filtro());
    expect(JSON.stringify(vendidos)).not.toContain(p.gelo);
  });

  // A Movimentação filtra pelo dia de calendário (no fuso da empresa), que pode ser o seguinte ao dia operacional.
  const diaSeguinte = () => new Date(Date.parse(`${dia}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

  const mesmoTotal = async (total: string, quantidade: number) => {
    const geral = await relatorio('/api/relatorios/vendas-geral', filtro());
    expect(geral.resumo).toMatchObject({ quantidade, total });
    const forma = await relatorio('/api/relatorios/vendas-forma-pagamento', filtro());
    expect(forma.totalGeral).toMatchObject({ quantidade, total });
    const abc = await relatorio('/api/relatorios/curva-abc', filtro());
    expect(abc.resumo).toMatchObject({ faturamento: total });
    // O Dashboard guarda 60 s por filtro: o treino muda a chave do cache (a empresa de teste não tem loja de treino).
    const dash = await relatorio('/api/dashboard', {
      mes: dia.slice(0, 7),
      lojaId: loja2,
      treino: quantidade ? 'excluir' : 'incluir',
    });
    expect(dash.vendas).toMatchObject({ total, quantidade });
    const evol = await relatorio('/api/relatorios/evolucao-vendas', {
      ano1: String(Number(dia.slice(0, 4)) - 1),
      ano2: dia.slice(0, 4),
      mes: dia.slice(5, 7),
      tipo: 'dia',
      lojaIds: loja2,
    });
    expect(evol.totais).toMatchObject({ totalAno2: total });
    const vendidos = await relatorio('/api/relatorios/produtos-vendidos', filtro());
    expect(vendidos.resumo).toMatchObject({ valorTotal: total });
    const pc = await relatorio('/api/relatorios/produtos-clientes', filtro());
    if (quantidade) expect(pc.resumo).toMatchObject({ clientes: 1, vendas: quantidade, valor: total });
    else expect(pc.total).toBe(0);
  };

  it('finalizada: o mesmo total em todos, o caixa "ERP", o filtro pelo caixa 0 e a saída na Movimentação', async () => {
    await mesmoTotal('16.00', 1);
    const geral = await relatorio('/api/relatorios/vendas-geral', filtro());
    expect(geral.itens).toEqual([expect.objectContaining({ id: venda.id, numeroCaixa: 0 })]);
    // O arquivo: a célula Caixa da venda do ERP é o texto "ERP" (a do caixa do PDV continua número,
    // `relatorio-vendas-geral.test.ts`).
    const arquivo = await amb
      .http()
      .get('/api/relatorios/vendas-geral/exportar')
      .query({ ...filtro(), formato: 'xlsx' })
      .set(bearer(admin))
      .buffer(true)
      .parse((res, cb) => {
        const partes: Buffer[] = [];
        res.on('data', (b: Buffer) => partes.push(b));
        res.on('end', () => cb(null, Buffer.concat(partes)));
      });
    expect(arquivo.status).toBe(200);
    const livro = new ExcelJS.Workbook();
    await livro.xlsx.load(arquivo.body as unknown as ArrayBuffer);
    const linhas: unknown[][] = [];
    livro.worksheets[0]!.eachRow((r) => linhas.push((r.values as unknown[]).slice(1)));
    const [cabecalho, ...dados] = linhas as [string[], ...unknown[][]];
    expect(dados).toHaveLength(1);
    expect(dados[0]![cabecalho.indexOf('Caixa')]).toBe('ERP');
    expect(dados[0]![cabecalho.indexOf('Venda')]).toBe(venda.numeroExibicao);
    // A relevância `compra` também na loja 2 (a de cada loja onde o cliente comprou).
    const relev = await consultar<{ loja_id: string }>(
      emp.nomeBanco,
      `select loja_id from pessoas_relevancia_loja
        where pessoa_id = $1 and motivo = 'compra' and excluido_em is null order by loja_id = $2`,
      [cliente, loja2],
    );
    expect(relev.map((r) => r.loja_id)).toEqual([loja1, loja2]);
    expect(
      (await relatorio('/api/relatorios/vendas-geral', filtro({ numeroCaixa: '0' }))).resumo,
    ).toMatchObject({
      quantidade: 1,
    });
    const porCaixa = await relatorio('/api/relatorios/vendas-geral', filtro({ agruparPor: 'caixa' }));
    expect(porCaixa.itens.map((g: { rotulo: string }) => g.rotulo)).toEqual([expect.stringContaining('ERP')]);
    const mov = await relatorio('/api/relatorios/movimentacao-estoque', {
      estoqueId: estoque2,
      dataInicial: dia,
      dataFinal: diaSeguinte(),
      tiposMovimento: 'VENDA_ERP',
    });
    expect(
      mov.itens.map((l: { tipoMovimento: string; produtoId: string; quantidade: string }) => [
        l.produtoId,
        l.quantidade,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [p.refri, '-2.000'],
        [p.salgado, '-1.000'],
      ]),
    );
  });

  it('fora do Fechamento de caixa (não tem sessão)', async () => {
    const f = await relatorio('/api/relatorios/fechamento-caixa', filtro());
    expect(f).toMatchObject({ total: 0, sessoesSemFechamento: 0, resumo: { sessoes: 0 } });
  });

  it('cancelada: sai de todos (fica nas Canceladas) e volta ao estoque na Movimentação', async () => {
    const r = await cancelar(venda.id, { formaDevolucao: 'dinheiro_cofre' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // Só o pagamento vivo é estornado; o tirado antes do Finalizar continua como estava.
    expect(
      await consultar(
        emp.nomeBanco,
        'select sequencia, status from pagamentos_venda where venda_id = $1 order by sequencia',
        [venda.id],
      ),
    ).toEqual([
      { sequencia: 1, status: 'estornado' },
      { sequencia: 2, status: 'pendente' },
    ]);
    // Os estornos só das saídas vivas (2), sem o gelo.
    expect((await movimentos(venda.id)).filter((m) => m.tipo_movimento === 'CANC_VENDA_ERP')).toHaveLength(2);
    await mesmoTotal('0.00', 0);
    expect(
      (await relatorio('/api/relatorios/vendas-geral', filtro({ tipo: 'canceladas' }))).resumo,
    ).toMatchObject({ quantidade: 1 });
    const mov = await relatorio('/api/relatorios/movimentacao-estoque', {
      estoqueId: estoque2,
      dataInicial: dia,
      dataFinal: diaSeguinte(),
      tiposMovimento: 'CANC_VENDA_ERP',
    });
    expect(mov.itens).toHaveLength(2);
    expect(await saldo(p.refri, estoque2)).toBe(10);
    expect((await relatorio('/api/relatorios/fechamento-caixa', filtro())).total).toBe(0);
  });
});

describe('o FEFO da venda do ERP só com os lotes vendáveis (F3-B72; D290 (A); decisão 298)', () => {
  /** A data de calendário da loja deslocada de `dias` (a conta do `now() at time zone fuso_horario`). */
  const diaDaLoja = async (lojaId: string, dias: number) =>
    (
      await consultar<{ d: string }>(
        emp.nomeBanco,
        'select ((now() at time zone fuso_horario)::date + $2::int)::text as d from lojas where id = $1',
        [lojaId, dias],
      )
    )[0]!.d;

  const novoLote = (produtoId: string, texto: string, validade: string) =>
    inserir('insert into produtos_lotes (produto_id, lote, validade) values ($1, $2, $3)', [
      produtoId,
      texto,
      validade,
    ]);

  /**
   * O produto com os quatro lotes com saldo no estoque da loja: o vencido ontem (2), o inativo (2) e o excluído (2), os
   * três vencendo antes do válido (`validos`, daqui a 30 dias e depois). A entrada vai com todos vendáveis; o
   * vencimento, a inativação e a exclusão vêm depois, no cadastro (o acerto recusaria a entrada no lote vencido).
   */
  async function cenario(
    produtoId: string,
    validos: Array<[texto: string, quantidade: string]>,
    { lojaId = loja1, estoqueId = estoque1, custo = '2.00' } = {},
  ) {
    const fora = {
      vencido: await novoLote(produtoId, `${produtoId.slice(-4)}-V`, await diaDaLoja(lojaId, 1)),
      inativo: await novoLote(produtoId, `${produtoId.slice(-4)}-I`, await diaDaLoja(lojaId, 2)),
      excluido: await novoLote(produtoId, `${produtoId.slice(-4)}-E`, await diaDaLoja(lojaId, 3)),
    };
    const ids: string[] = [];
    for (const [i, [texto]] of validos.entries())
      ids.push(await novoLote(produtoId, texto, await diaDaLoja(lojaId, 30 + i)));
    await entrada(
      [
        ...Object.values(fora).map((loteId) => ({ produto: produtoId, quantidade: '2', custo, loteId })),
        ...validos.map(([, quantidade], i) => ({ produto: produtoId, quantidade, custo, loteId: ids[i]! })),
      ],
      estoqueId,
    );
    await consultar(emp.nomeBanco, 'update produtos_lotes set validade = $2 where id = $1', [
      fora.vencido,
      await diaDaLoja(lojaId, -1),
    ]);
    await consultar(emp.nomeBanco, 'update produtos_lotes set ativo = false where id = $1', [fora.inativo]);
    await consultar(emp.nomeBanco, 'update produtos_lotes set excluido_em = now() where id = $1', [
      fora.excluido,
    ]);
    return { ...fora, validos: ids };
  }

  const saldosLote = async (ids: string[]) => {
    const r: number[] = [];
    for (const id of ids) r.push(await saldoLote(id));
    return r;
  };

  /** As saídas da venda de `produtoId`: [tipo, lote, quantidade], na ordem de lançamento. */
  const saidas = async (vendaId: string, produtoId: string) =>
    (await movimentos(vendaId))
      .filter((m) => m.produto_id === produtoId)
      .map((m) => [m.tipo_movimento, m.lote_id, m.quantidade]);

  it('sem lote escolhido: só o válido baixa; a sobra além dele sai sem lote; o cancelamento devolve aos mesmos lotes', async () => {
    const prod = await produto('CERVEJA FEFO D290', '5.00');
    const c = await cenario(prod, [['FV-1', '3']]);
    const r = await finalizarOk({
      itens: [{ produtoId: prod, quantidade: '5' }],
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '25.00' }],
    });
    expect(await saidas(r.id, prod)).toEqual([
      ['VENDA_ERP', c.validos[0], '-3.000'],
      ['VENDA_ERP', null, '-2.000'],
    ]);
    // O vencido, o inativo e o excluído ficam como estavam (2 cada).
    expect(await saldosLote([c.vencido, c.inativo, c.excluido, c.validos[0]!])).toEqual([2, 2, 2, 0]);
    // O item continua sem lote escolhido (o lote de cada parte fica nos movimentos, como no FEFO de antes).
    const det = await amb.http().get(`/api/vendas/${r.id}`).set(bearer(admin));
    expect(det.status, JSON.stringify(det.body)).toBe(200);
    expect(det.body.itens[0]).toMatchObject({ produtoId: prod, loteId: null });

    const cc = await cancelar(r.id, { formaDevolucao: 'dinheiro_cofre' });
    expect(cc.status, JSON.stringify(cc.body)).toBe(200);
    expect((await saidas(r.id, prod)).filter(([t]) => t === 'CANC_VENDA_ERP')).toEqual([
      ['CANC_VENDA_ERP', c.validos[0], '3.000'],
      ['CANC_VENDA_ERP', null, '2.000'],
    ]);
    expect(await saldosLote([c.vencido, c.inativo, c.excluido, c.validos[0]!])).toEqual([2, 2, 2, 3]);
  });

  it('com só o vencido, o inativo e o excluído com saldo, a saída fica sem lote', async () => {
    const prod = await produto('AGUA FEFO D290', '3.00');
    const c = await cenario(prod, []);
    const r = await finalizarOk({
      itens: [{ produtoId: prod, quantidade: '4' }],
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '12.00' }],
    });
    expect(await saidas(r.id, prod)).toEqual([['VENDA_ERP', null, '-4.000']]);
    expect(await saldosLote([c.vencido, c.inativo, c.excluido])).toEqual([2, 2, 2]);
    expect(await saldo(prod)).toBe(2);
  });

  it('o lote que vence hoje no fuso da loja entra e o de ontem não, com o dia da loja diferente do dia em UTC', async () => {
    // O fuso que deixa a data da loja diferente da do UTC, com o dia da loja, o de ontem e o do UTC numa consulta só
    // (o mesmo `now()`, sem um segundo relógio do JS): 12 h atrás das 0 h às 11 h (UTC), 14 h à frente das 11 h em
    // diante. A meia-noite da loja (12 h UTC num, 10 h UTC no outro) fica a pelo menos 1 h, então o Finalizar, mais
    // tarde, lê o mesmo dia; a virada do dia em UTC no meio do teste não muda o dia da loja.
    const [{ fuso, hoje, ontem, utc }] = (await consultar<{
      fuso: string;
      hoje: string;
      ontem: string;
      utc: string;
    }>(
      emp.nomeBanco,
      `select f.fuso, (now() at time zone f.fuso)::date::text as hoje,
              ((now() at time zone f.fuso)::date - 1)::text as ontem, (now() at time zone 'UTC')::date::text as utc
         from (select case when extract(hour from now() at time zone 'UTC') < 11 then 'Etc/GMT+12'
                           else 'Pacific/Kiritimati' end as fuso) f`,
    )) as [{ fuso: string; hoje: string; ontem: string; utc: string }];
    expect(hoje).not.toBe(utc);
    const loja3 = await criarLoja(emp.nomeBanco, 3, 'Loja 3 - Fuso');
    await consultar(emp.nomeBanco, 'update lojas set fuso_horario = $2 where id = $1', [loja3, fuso]);
    await consultar(emp.nomeBanco, 'insert into caixas (loja_id, numero, sistema) values ($1, 0, true)', [
      loja3,
    ]);
    const [{ id: estoque3 }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      'select estoque_id as id from lojas where id = $1',
      [loja3],
    )) as [{ id: string }];
    expect(await diaDaLoja(loja3, 0)).toBe(hoje);
    const prod = await produto('REFRI FUSO D290', '4.00');
    const venceHoje = await novoLote(prod, 'FH-1', await diaDaLoja(loja3, 1));
    const venceuOntem = await novoLote(prod, 'FO-1', await diaDaLoja(loja3, 2));
    await entrada(
      [
        { produto: prod, quantidade: '2', custo: '1.50', loteId: venceHoje },
        { produto: prod, quantidade: '2', custo: '1.50', loteId: venceuOntem },
      ],
      estoque3,
    );
    for (const [loteId, validade] of [
      [venceHoje, hoje],
      [venceuOntem, ontem],
    ] as const)
      await consultar(emp.nomeBanco, 'update produtos_lotes set validade = $2 where id = $1', [
        loteId,
        validade,
      ]);
    const r = await finalizarOk(
      {
        itens: [{ produtoId: prod, quantidade: '3' }],
        pagamentos: [{ formaPagamentoId: dinheiro, valor: '12.00' }],
      },
      loja3,
    );
    expect(await saidas(r.id, prod)).toEqual([
      ['VENDA_ERP', venceHoje, '-2.000'],
      ['VENDA_ERP', null, '-1.000'],
    ]);
    expect([await saldoLote(venceHoje), await saldoLote(venceuOntem)]).toEqual([0, 2]);
  });

  it('a ficha técnica e o componente do combo seguem a mesma regra', async () => {
    const insumo = await produto('FARINHA FEFO D290', '0', { tipo: 'materia_prima' }, kg);
    const produzido = await produto('PAO FEFO D290', '6.00', { tipo: 'produzido', usa_ficha_tecnica: true });
    await inserir(
      `insert into produtos_componentes (produto_id, tipo, componente_id, quantidade, perda_pct) values ($1, 'ficha_tecnica', $2, 0.500, 0)`,
      [produzido, insumo],
    );
    const componente = await produto('SUCO FEFO D290', '3.00');
    const combo = await produto('COMBO FEFO D290', '9.00', { tipo: 'kit' });
    await inserir(
      `insert into produtos_componentes (produto_id, tipo, componente_id, quantidade, ordem) values ($1, 'kit', $2, 3, 1)`,
      [combo, componente],
    );
    const ci = await cenario(insumo, [['FI-1', '1']], { custo: '4.00' });
    const cc = await cenario(componente, [['FC-1', '5']], { custo: '1.00' });
    const r = await finalizarOk({
      itens: [
        { produtoId: produzido, quantidade: '3' },
        { produtoId: combo, quantidade: '1' },
      ],
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '27.00' }],
    });
    // A ficha: 3 × 0,500 = 1,500 de farinha, 1 do lote válido e a sobra sem lote; o combo: 3 sucos do válido.
    expect(await saidas(r.id, insumo)).toEqual([
      ['BAIXA_INSUMO', ci.validos[0], '-1.000'],
      ['BAIXA_INSUMO', null, '-0.500'],
    ]);
    expect(await saidas(r.id, componente)).toEqual([['VENDA_ERP', cc.validos[0], '-3.000']]);
    for (const c of [ci, cc]) expect(await saldosLote([c.vencido, c.inativo, c.excluido])).toEqual([2, 2, 2]);
  });

  it('com `estoque.lote_baixa_sem_informar` diferente de `fefo`, nada se divide (como antes)', async () => {
    const prod = await produto('GELO FEFO D290', '10.00');
    const c = await cenario(prod, [['FG-1', '5']]);
    expect((await configurar({ 'estoque.lote_baixa_sem_informar': 'nao_baixar' })).status).toBe(200);
    try {
      const r = await finalizarOk({
        itens: [{ produtoId: prod, quantidade: '2' }],
        pagamentos: [{ formaPagamentoId: dinheiro, valor: '20.00' }],
      });
      expect(await saidas(r.id, prod)).toEqual([['VENDA_ERP', null, '-2.000']]);
      expect(await saldoLote(c.validos[0]!)).toBe(5);
    } finally {
      expect((await configurar({ 'estoque.lote_baixa_sem_informar': 'fefo' })).status).toBe(200);
    }
  });
});

describe('recalcular-saldos', () => {
  it('a projeção refeita pelo razão é idêntica depois das vendas do ERP e dos cancelamentos', async () => {
    const r = await verificarSaldos(dona);
    expect(projecaoIdentica(r), JSON.stringify(r)).toBe(true);
  });
});
