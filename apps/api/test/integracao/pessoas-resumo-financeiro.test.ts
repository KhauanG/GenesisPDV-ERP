/**
 * As abas "Vendas e Financeiro" e "Total" da ficha da pessoa e os cards do financeiro do Dashboard (Fase 4, F4-B12; ERP
 * 6 e 7.2; README da API › decisão 319): o crédito na hora (limite, em aberto, disponível, atraso no fuso da loja da
 * conta e o bloqueio por atraso), as contas a receber e a pagar em aberto, as últimas vendas (a cancelada e a baixa
 * interna marcadas), os orçamentos, os totais de compras (vida e 12 meses, o ticket médio, o produto mais comprado e o
 * devolvido pelas trocas), as entradas do fornecedor pelos estoques permitidos (não pelas lojas), a loja de treino fora
 * por padrão, as permissões e as lojas permitidas, a exclusão recusada com conta em aberto; no Dashboard, o total, o
 * recebido, o em aberto e o atrasado do mês e o painel "Contas vencendo hoje". Os nomes, CPFs e valores são inventados.
 */
import type {
  ContaFinanceiraDetalhe,
  Dashboard,
  ResumoFinanceiroPessoa,
  TotaisPessoa,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lerHojeNaEmpresa } from '../../src/comum/fuso.js';
import {
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  SENHA_TESTE,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';
import { carregarMassaVendas, type MassaVendas, type PontoMassa } from './massa-relatorios-vendas.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let admin: string;
let m: MassaVendas;
let hoje: string;
let receita: string;
let despesa: string;
let caderneta: string;
let pix: string;
let fiel: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

const dia = (n: number, base = hoje) =>
  new Date(Date.parse(`${base}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const umaLinha = async <T extends Record<string, unknown>>(
  banco: string,
  sql: string,
  params: unknown[] = [],
) => (await consultar<T>(banco, sql, params))[0]!;

async function perfil(banco: string, chave: string, permissoes: string[]): Promise<void> {
  const { id } = await umaLinha<{ id: string }>(
    banco,
    'insert into perfis (nome, descricao, chave_sistema) values ($1, $2, $1) returning id',
    [chave, 'teste'],
  );
  for (const p of permissoes)
    await consultar(banco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [id, p]);
}

const planos = async (banco: string) => ({
  receita: (
    await umaLinha<{ id: string }>(banco, "select id from planos_contas where chave_sistema = 'vendas_erp'")
  ).id,
  despesa: (
    await umaLinha<{ id: string }>(
      banco,
      "select id from planos_contas where natureza = 'analitica' and tipo = 'despesa' and ativo order by codigo limit 1",
    )
  ).id,
});

/** Uma conta pela rota (as parcelas no formato da tela). */
async function novaConta(
  token: string,
  tipo: 'receber' | 'pagar',
  corpo: Record<string, unknown>,
): Promise<ContaFinanceiraDetalhe> {
  const r = await amb
    .http()
    .post(tipo === 'pagar' ? '/api/contas-pagar' : '/api/contas-receber')
    .set(bearer(token))
    .send({
      descricao: tipo === 'pagar' ? 'Compra de teste' : 'Venda de teste',
      planoContasId: tipo === 'pagar' ? despesa : receita,
      dataLancamento: dia(-60),
      competencia: `${hoje.slice(0, 7)}-01`,
      ...corpo,
    });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as ContaFinanceiraDetalhe;
}

async function resumo(token: string, pessoaId: string, query: Record<string, string> = {}) {
  const r = await amb
    .http()
    .get(`/api/pessoas/${pessoaId}/resumo-financeiro`)
    .query(query)
    .set(bearer(token));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as ResumoFinanceiroPessoa;
}

async function totais(token: string, pessoaId: string, query: Record<string, string> = {}) {
  const r = await amb.http().get(`/api/pessoas/${pessoaId}/totais`).query(query).set(bearer(token));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as TotaisPessoa;
}

const novaPessoa = async (token: string, nome: string, categorias = ['cliente']) => {
  const r = await amb.http().post('/api/pessoas').set(bearer(token)).send({ nome, tipo: 'PF', categorias });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
};

/** Uma venda do PDV pelo push (dinheiro), com o cliente; devolve o id e os itens do payload. */
async function vender(
  p: PontoMassa,
  diaOperacional: string,
  itens: Array<{ produto: keyof MassaVendas['produtos']; quantidade: number; preco: string }>,
  clienteId: string | null,
  forma: { id: string; tipo: 'dinheiro' | 'consumo_interno' } = { id: m.formas.dinheiro, tipo: 'dinheiro' },
) {
  const total = itens.reduce((t, i) => t + Number(i.preco) * i.quantidade, 0).toFixed(2);
  const v = m.venda(p, {
    dia: diaOperacional,
    finalizadaEm: `${diaOperacional}T15:00:00.000Z`,
    clienteId,
    itens: itens.map((i) => ({ produto: m.produtos[i.produto], quantidade: i.quantidade, preco: i.preco })),
    pagamentos: [{ forma: forma.id, tipo: forma.tipo, valor: total }],
  });
  await m.aplicar(p, 'venda.finalizada', v.payload);
  return { ...v.venda, itens: v.payload.itens_venda as Array<{ id: string; produto_id: string }> };
}

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  const contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  hoje = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().consulta((db) => lerHojeNaEmpresa(db)),
  );
  ({ receita, despesa } = await planos(emp.nomeBanco));
  caderneta = (
    await umaLinha<{ id: string }>(
      emp.nomeBanco,
      "select id from formas_pagamento where tipo_forma = 'crediario' and a_prazo",
    )
  ).id;
  pix = m.formas.pix;
  fiel = await novaPessoa(admin, 'Cliente Fiel');
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('Pessoas › Total (GET /pessoas/:id/totais)', () => {
  it('soma só as vendas que contam: sem a cancelada, a baixa interna e a loja de treino; o devolvido pelas trocas', async () => {
    const c = m.pontos.centro;
    const antiga = await vender(c, '2020-06-10', [{ produto: 'fardo', quantidade: 2, preco: '60.00' }], fiel);
    const recente = await vender(c, dia(-10), [{ produto: 'lata', quantidade: 3, preco: '5.00' }], fiel);
    const cancelada = await vender(c, dia(-5), [{ produto: 'fardo', quantidade: 1, preco: '60.00' }], fiel);
    await m.aplicar(c, 'venda.cancelada', {
      vendas: {
        id: cancelada.id,
        status: 'cancelada',
        cancelada_em: `${dia(-5)}T15:10:00.000Z`,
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
    const avarias = (
      await umaLinha<{ id: string }>(
        emp.nomeBanco,
        "select id from formas_pagamento where tipo_forma = 'consumo_interno' and excluido_em is null order by ordem limit 1",
      )
    ).id;
    const interna = await vender(c, dia(-3), [{ produto: 'gelo', quantidade: 1, preco: '10.00' }], fiel, {
      id: avarias,
      tipo: 'consumo_interno',
    });
    const treino = await vender(
      m.pontos.treino,
      dia(-2),
      [{ produto: 'gelo', quantidade: 1, preco: '10.00' }],
      fiel,
    );
    // A troca de 1 lata da venda recente (R$ 5,00, em dinheiro): o cliente vem da venda de origem.
    const trocaId = uuidv7();
    const movimentoId = uuidv7();
    const linha = { loja_id: c.loja, caixa_id: c.caixa, numero_caixa: c.numero, terminal_id: c.terminal };
    const ocorrida = `${dia(-1)}T15:00:00.000Z`;
    await m.aplicar(c, 'troca.registrada', {
      trocas: {
        id: trocaId,
        ...linha,
        sessao_caixa_id: c.sessao,
        venda_origem_id: recente.id,
        sem_venda_origem: false,
        cliente_id: null,
        operador_id: m.operador,
        autorizado_por_id: m.operador,
        motivo: 'Embalagem danificada',
        resolucao: 'dinheiro',
        valor_total: '5.00',
        vale_id: null,
        venda_nova_id: null,
        movimento_caixa_id: movimentoId,
        documento_fiscal_id: null,
        ocorrida_em: ocorrida,
        status: 'registrada',
      },
      itens_troca: [
        {
          id: uuidv7(),
          troca_id: trocaId,
          sequencia: 1,
          item_venda_origem_id: recente.itens[0]!.id,
          produto_id: recente.itens[0]!.produto_id,
          variacao_id: null,
          lote_id: null,
          quantidade: '1.000',
          valor_unitario: '5.0000',
          valor_total: '5.00',
          destino: 'estoque',
          motivo: null,
        },
      ],
      vales: [],
      movimentos_vale: [],
      movimentos_caixa: [
        {
          id: movimentoId,
          sessao_caixa_id: c.sessao,
          ...linha,
          tipo: 'devolucao_troca',
          forma_pagamento_id: null,
          valor: '5.00',
          operador_id: m.operador,
          quem_retira_usuario_id: null,
          quem_retira_nome: null,
          observacao: 'Devolução da troca',
          inf_adicionais: null,
          ocorrido_em: ocorrida,
          autorizado_por_id: m.operador,
          troca_id: trocaId,
        },
      ],
    });

    const t = await totais(admin, fiel);
    expect(t).toMatchObject({
      totalComprado: '135.00',
      quantidadeCompras: 2,
      ticketMedio: '67.50',
      totalComprado12Meses: '15.00',
      quantidadeCompras12Meses: 1,
      primeiraCompra: '2020-06-10',
      ultimaCompra: dia(-10),
      produtoMaisComprado: {
        produtoId: m.produtos.fardo.id,
        nome: 'Fardo 12 latas',
        quantidade: '2.000',
        unidade: 'UN',
        valor: '120.00',
      },
      totalDevolvido: '5.00',
      totalEmAberto: '0.00',
      maiorAtrasoDias: 0,
      lojasParciais: false,
    });
    // Com a loja de treino: a venda de treino entra (a cancelada e a baixa interna continuam fora).
    expect(await totais(admin, fiel, { treino: 'incluir' })).toMatchObject({
      totalComprado: '145.00',
      quantidadeCompras: 3,
      ultimaCompra: dia(-2),
    });

    // As últimas vendas (aba Vendas e Financeiro): a mais recente primeiro, a cancelada e a baixa interna marcadas.
    const r = await resumo(admin, fiel);
    expect(r.ultimasVendas.map((v) => [v.id, v.status, v.baixaInterna, v.total])).toEqual([
      [interna.id, 'finalizada', true, '10.00'],
      [cancelada.id, 'cancelada', false, '60.00'],
      [recente.id, 'finalizada', false, '15.00'],
      [antiga.id, 'finalizada', false, '120.00'],
    ]);
    expect(r.ultimasVendas[0]).toMatchObject({ data: dia(-3), lojaNome: 'Loja Centro' });
    const comTreino = await resumo(admin, fiel, { treino: 'incluir' });
    expect(comTreino.ultimasVendas[0]!.id).toBe(treino.id);
  });

  it('pessoa sem compras: zeros e o produto mais comprado vazio; 404 para a pessoa que não existe', async () => {
    const nova = await novaPessoa(admin, 'Cliente Novo');
    expect(await totais(admin, nova)).toMatchObject({
      totalComprado: '0.00',
      quantidadeCompras: 0,
      ticketMedio: '0.00',
      primeiraCompra: null,
      ultimaCompra: null,
      produtoMaisComprado: null,
      totalDevolvido: '0.00',
    });
    const fora = '0190f1a0-0000-7000-8000-000000000000';
    expect((await amb.http().get(`/api/pessoas/${fora}/totais`).set(bearer(admin))).status).toBe(404);
    expect((await amb.http().get(`/api/pessoas/${fora}/resumo-financeiro`).set(bearer(admin))).status).toBe(
      404,
    );
    expect((await amb.http().get('/api/pessoas/nao-e-uuid/totais').set(bearer(admin))).status).toBe(422);
  });
});

describe('Pessoas › Vendas e Financeiro (GET /pessoas/:id/resumo-financeiro)', () => {
  it('crédito na hora, contas a receber e a pagar em aberto, orçamentos, treino fora por padrão', async () => {
    await consultar(emp.nomeBanco, "update pessoas set limite_compras = '500.00' where id = $1", [fiel]);
    // Na caderneta, vencida há 40 dias (crédito); no PIX, a vencer (não é crédito); na loja de treino, na caderneta.
    const vencida = await novaConta(admin, 'receber', {
      pessoaId: fiel,
      lojaId: m.lojas.centro,
      formaPagamentoId: caderneta,
      documento: 'CAD-1',
      parcelas: [{ vencimento: dia(-40), valor: '100,00' }],
    });
    await novaConta(admin, 'receber', {
      pessoaId: fiel,
      lojaId: m.lojas.centro,
      formaPagamentoId: pix,
      parcelas: [{ vencimento: dia(10), valor: '50,00' }],
    });
    await novaConta(admin, 'receber', {
      pessoaId: fiel,
      lojaId: m.lojas.treino,
      formaPagamentoId: caderneta,
      parcelas: [{ vencimento: hoje, valor: '30,00' }],
    });
    await novaConta(admin, 'pagar', {
      pessoaId: fiel,
      lojaId: m.lojas.centro,
      parcelas: [{ vencimento: dia(-5), valor: '70,00' }],
    });
    const o = await amb
      .http()
      .post('/api/orcamentos')
      .set(bearer(admin))
      .send({
        lojaId: m.lojas.centro,
        pessoaId: fiel,
        nome: 'CLIENTE FIEL',
        data: hoje,
        diasValidade: 15,
        itens: [{ produtoId: m.produtos.lata.id, quantidade: '2' }],
      });
    expect(o.status, JSON.stringify(o.body)).toBe(201);

    const r = await resumo(admin, fiel);
    expect(r.fornecedor).toBe(false);
    expect(r.credito).toEqual({
      limite: '500.00',
      limiteProprio: true,
      emAberto: '100.00',
      disponivel: '400.00',
      atrasado: '100.00',
      maiorAtrasoDias: 40,
      bloqueadaCredito: false,
      // 40 dias de atraso passam dos 30 do `financeiro.dias_bloqueio_atraso` (o padrão).
      bloqueadoPorAtraso: true,
      diasBloqueioAtraso: 30,
      // F4-B24: o `LIMITE_CREDITO_EXCEDIDO` aberto da pessoa (nenhum: o saldo cabe no limite).
      alertaLimite: null,
      // F4-B25: os alertas abertos dos recebimentos de crediário no caixa (nenhum).
      alertasRecebimento: [],
    });
    expect(r.contasReceber).toMatchObject({ quantidade: 2, saldo: '150.00', atrasado: '100.00' });
    expect(
      r.contasReceber!.itens.map((i) => [i.vencimento, i.saldo, i.situacaoExibida, i.diasAtraso]),
    ).toEqual([
      [dia(-40), '100.00', 'atrasada', 40],
      [dia(10), '50.00', 'em_aberto', 0],
    ]);
    expect(r.contasReceber!.itens[0]).toMatchObject({
      contaId: vencida.id,
      contaCodigo: vencida.codigo,
      documento: 'CAD-1',
      numero: 1,
      quantidadeParcelas: 1,
      lojaNome: 'Loja Centro',
    });
    expect(r.contasPagar).toMatchObject({ quantidade: 1, saldo: '70.00', atrasado: '70.00' });
    expect(r.orcamentos).toEqual([
      expect.objectContaining({ id: o.body.id, total: '10.00', situacao: 'aberto', lojaNome: 'Loja Centro' }),
    ]);
    // O admin vê os recebimentos e as notas: a lista vem, vazia (a pessoa não é fornecedor de nada).
    expect(r.entradas).toEqual([]);
    expect(r.lojasParciais).toBe(false);

    // Com a loja de treino: a conta dela entra no crédito e nas contas a receber.
    const t = await resumo(admin, fiel, { treino: 'incluir' });
    expect(t.credito).toMatchObject({ emAberto: '130.00', disponivel: '370.00', atrasado: '100.00' });
    expect(t.contasReceber).toMatchObject({ quantidade: 3, saldo: '180.00' });

    // Os totais com o em aberto (todas as formas) e o maior atraso.
    expect(await totais(admin, fiel)).toMatchObject({ totalEmAberto: '150.00', maiorAtrasoDias: 40 });

    // Sem o limite próprio, o padrão da empresa (R$ 0,00): o disponível fica negativo.
    await consultar(emp.nomeBanco, 'update pessoas set limite_compras = null where id = $1', [fiel]);
    expect((await resumo(admin, fiel)).credito).toMatchObject({
      limite: '0.00',
      limiteProprio: false,
      disponivel: '-100.00',
    });
  });

  it('cada bloco com a sua permissão; o usuário de outra loja vê o crédito de todas e nada das outras lojas', async () => {
    await perfil(emp.nomeBanco, 'so_pessoas', ['pessoas.ver']);
    await criarUsuario(emp.nomeBanco, {
      login: 'sopessoas',
      perfil: 'so_pessoas',
      lojas: [m.lojas.centro, m.lojas.bairro, m.lojas.treino],
    });
    const soPessoas = await amb.entrar(emp.codigo, 'sopessoas', SENHA_TESTE);
    const r = await resumo(soPessoas, fiel);
    expect(r).toMatchObject({
      credito: null,
      contasReceber: null,
      contasPagar: null,
      orcamentos: null,
      entradas: null,
    });
    expect(r.ultimasVendas.length).toBe(4);
    expect(await totais(soPessoas, fiel)).toMatchObject({
      totalComprado: '135.00',
      totalEmAberto: null,
      maiorAtrasoDias: null,
    });

    await perfil(emp.nomeBanco, 'receber_bairro', ['pessoas.ver', 'contas_receber.ver', 'recebimentos.ver']);
    await criarUsuario(emp.nomeBanco, {
      login: 'bairro1',
      perfil: 'receber_bairro',
      lojas: [m.lojas.bairro],
    });
    const bairro = await amb.entrar(emp.codigo, 'bairro1', SENHA_TESTE);
    const b = await resumo(bairro, fiel);
    // O crédito é da pessoa em todas as lojas (como no caixa); as listas, só das lojas permitidas.
    expect(b.credito).toMatchObject({ emAberto: '100.00', maiorAtrasoDias: 40 });
    expect(b.contasReceber).toEqual({ quantidade: 0, saldo: '0.00', atrasado: '0.00', itens: [] });
    expect(b).toMatchObject({
      contasPagar: null,
      orcamentos: null,
      entradas: [],
      ultimasVendas: [],
      lojasParciais: true,
    });
    expect(await totais(bairro, fiel)).toMatchObject({
      totalComprado: '0.00',
      totalEmAberto: '0.00',
      lojasParciais: true,
    });

    // Sem `pessoas.ver`: 403.
    await perfil(emp.nomeBanco, 'sem_pessoas', ['contas_receber.ver']);
    await criarUsuario(emp.nomeBanco, { login: 'sempessoas', perfil: 'sem_pessoas' });
    const sem = await amb.entrar(emp.codigo, 'sempessoas', SENHA_TESTE);
    expect((await amb.http().get(`/api/pessoas/${fiel}/resumo-financeiro`).set(bearer(sem))).status).toBe(
      403,
    );
    expect((await amb.http().get(`/api/pessoas/${fiel}/totais`).set(bearer(sem))).status).toBe(403);
  });

  it('as entradas do fornecedor: o mapeamento, a ordem e a visibilidade pelos estoques permitidos (não pelas lojas)', async () => {
    const fornecedor = await novaPessoa(admin, 'Distribuidora Entradas', ['fornecedor']);
    const estoqueDa = async (loja: string) =>
      (
        await umaLinha<{ id: string }>(emp.nomeBanco, 'select estoque_id as id from lojas where id = $1', [
          loja,
        ])
      ).id;
    const estCentro = await estoqueDa(m.lojas.centro);
    const estTreino = await estoqueDa(m.lojas.treino);
    // O CD: o estoque sem loja, compartilhado.
    const cd = (
      await umaLinha<{ id: string }>(
        emp.nomeBanco,
        "insert into estoques (nome, tipo) values ('CD - Entradas Teste', 'deposito') returning id",
      )
    ).id;
    const tipo = (
      await umaLinha<{ id: string }>(emp.nomeBanco, 'select id from tipos_estoque where padrao limit 1')
    ).id;
    const recebimento = async (loja: string, estoque: string, data: string, valor: string) =>
      umaLinha<{ id: string; codigo: number }>(
        emp.nomeBanco,
        `insert into recebimentos (loja_id, estoque_id, tipo_estoque_id, fornecedor_id, data_recebimento, valor_total)
         values ($1, $2, $3, $4, $5, $6) returning id, codigo`,
        [loja, estoque, tipo, fornecedor, data, valor],
      );
    // Os dados de cada documento (inventados): o da Centro no estoque da Centro, o do CD lançado na Centro e o da
    // loja de treino.
    const recCentro = await recebimento(m.lojas.centro, estCentro, dia(-5), '600.00');
    const recCd = await recebimento(m.lojas.centro, cd, dia(-1), '250.00');
    const recTreino = await recebimento(m.lojas.treino, estTreino, hoje, '40.00');
    const arquivo = (
      await umaLinha<{ id: string }>(
        emp.nomeBanco,
        `insert into arquivos (chave_armazenamento, nome_original, tipo_mime, tamanho_bytes, sha256, categoria)
         values ('empresa/xml/entradas.xml', 'entradas.xml', 'application/xml', 100, repeat('b', 64), 'xml_nfe_entrada')
         returning id`,
      )
    ).id;
    // A NF-e emitida às 23h30 de Brasília (02h30 UTC do dia seguinte): a data é a da emissão no fuso da loja.
    const nota = (
      await umaLinha<{ id: string }>(
        emp.nomeBanco,
        `insert into notas_entrada (loja_id, estoque_id, tipo_estoque_id, fornecedor_id, chave, serie, numero,
           data_emissao, emitente_cnpj, emitente_nome, emitente_uf, destinatario_cnpj, valor_produtos, valor_total,
           protocolo_numero, protocolo_data, protocolo_status, assinatura, xml_arquivo_id)
         values ($1, $2, $3, $4, '35261099887766000105550010000123451000012345', 1, 12345, $5, '99887766000105',
                 'DISTRIBUIDORA ENTRADAS', 'SP', '11222333000181', '657.00', '763.77', '135260000000101', $5, 100,
                 'valida', $6)
         returning id`,
        [m.lojas.centro, estCentro, tipo, fornecedor, `${dia(-3)}T23:30:00-03:00`, arquivo],
      )
    ).id;

    // O admin (todos os estoques): a mais recente primeiro, sem a loja de treino por padrão.
    const r = await resumo(admin, fornecedor);
    expect(r.fornecedor).toBe(true);
    expect(r.entradas).toEqual([
      {
        tipo: 'recebimento',
        id: recCd.id,
        documento: String(recCd.codigo),
        data: dia(-1),
        lojaNome: 'Loja Centro',
        valorTotal: '250.00',
        status: 'rascunho',
      },
      {
        tipo: 'nota_entrada',
        id: nota,
        documento: '12345/1',
        data: dia(-3),
        lojaNome: 'Loja Centro',
        valorTotal: '763.77',
        status: 'pendente',
      },
      {
        tipo: 'recebimento',
        id: recCentro.id,
        documento: String(recCentro.codigo),
        data: dia(-5),
        lojaNome: 'Loja Centro',
        valorTotal: '600.00',
        status: 'rascunho',
      },
    ]);
    expect((await resumo(admin, fornecedor, { treino: 'incluir' })).entradas!.map((e) => e.id)).toEqual([
      recTreino.id,
      recCd.id,
      nota,
      recCentro.id,
    ]);

    // Todas as lojas, mas só o estoque da Centro: os documentos do CD somem, como na tela de Recebimentos.
    await perfil(emp.nomeBanco, 'entradas_ver', ['pessoas.ver', 'recebimentos.ver', 'notas_entrada.ver']);
    await criarUsuario(emp.nomeBanco, {
      login: 'estcentro',
      perfil: 'entradas_ver',
      lojas: [m.lojas.centro, m.lojas.bairro, m.lojas.treino],
      estoques: [estCentro],
    });
    const soCentro = await amb.entrar(emp.codigo, 'estcentro', SENHA_TESTE);
    expect((await resumo(soCentro, fornecedor)).entradas!.map((e) => e.id)).toEqual([nota, recCentro.id]);
    expect((await amb.http().get(`/api/recebimentos/${recCd.id}`).set(bearer(soCentro))).status).toBe(404);

    // Só a Loja Bairro, com o estoque do CD: o recebimento do CD lançado na Centro aparece, como na listagem.
    await criarUsuario(emp.nomeBanco, {
      login: 'bairrocd',
      perfil: 'entradas_ver',
      lojas: [m.lojas.bairro],
      estoques: [cd],
    });
    const bairroCd = await amb.entrar(emp.codigo, 'bairrocd', SENHA_TESTE);
    expect((await resumo(bairroCd, fornecedor)).entradas!.map((e) => e.id)).toEqual([recCd.id]);
    const lista = await amb
      .http()
      .get('/api/recebimentos')
      .query({ fornecedorId: fornecedor })
      .set(bearer(bairroCd));
    expect(lista.status, JSON.stringify(lista.body)).toBe(200);
    expect((lista.body as { itens: Array<{ id: string }> }).itens.map((i) => i.id)).toEqual([recCd.id]);
  });

  it('o atraso de cada parcela é o de hoje no fuso da loja da conta', async () => {
    const kir = await criarLoja(emp.nomeBanco, 3, 'Loja Kiritimati');
    const pago = await criarLoja(emp.nomeBanco, 4, 'Loja Pago Pago');
    await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'Pacific/Kiritimati' where id = $1", [
      kir,
    ]);
    await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'Pacific/Pago_Pago' where id = $1", [
      pago,
    ]);
    const cliente = await novaPessoa(admin, 'Cliente Fuso');
    // O vencimento é hoje em Pago Pago (UTC−11): em Kiritimati (UTC+14) já é o dia seguinte, ou o outro.
    const { hoje_pago: hojePago, atraso } = await umaLinha<{ hoje_pago: string; atraso: number }>(
      emp.nomeBanco,
      `select (now() at time zone 'Pacific/Pago_Pago')::date::text as hoje_pago,
              ((now() at time zone 'Pacific/Kiritimati')::date - (now() at time zone 'Pacific/Pago_Pago')::date)::int
                as atraso`,
    );
    expect(atraso).toBeGreaterThanOrEqual(1);
    await novaConta(admin, 'receber', {
      pessoaId: cliente,
      lojaId: kir,
      formaPagamentoId: caderneta,
      dataLancamento: dia(-30, hojePago),
      parcelas: [{ vencimento: hojePago, valor: '10,00' }],
    });
    await novaConta(admin, 'receber', {
      pessoaId: cliente,
      lojaId: pago,
      formaPagamentoId: caderneta,
      dataLancamento: dia(-30, hojePago),
      parcelas: [{ vencimento: hojePago, valor: '20,00' }],
    });
    const r = await resumo(admin, cliente);
    expect(r.credito).toMatchObject({ emAberto: '30.00', atrasado: '10.00', maiorAtrasoDias: atraso });
    expect(r.contasReceber!.itens.map((i) => [i.lojaNome, i.situacaoExibida, i.diasAtraso]).sort()).toEqual([
      ['Loja Kiritimati', 'atrasada', atraso],
      ['Loja Pago Pago', 'em_aberto', 0],
    ]);
  });
});

describe('Pessoas › exclusão com conta em aberto', () => {
  it('a pessoa com conta a pagar em aberto não se exclui: inativa-se', async () => {
    const fornecedor = await novaPessoa(admin, 'Fornecedor Devedor', ['fornecedor']);
    await novaConta(admin, 'pagar', {
      pessoaId: fornecedor,
      lojaId: m.lojas.centro,
      parcelas: [{ vencimento: dia(15), valor: '42,00' }],
    });
    const r = await amb.http().delete(`/api/pessoas/${fornecedor}`).set(bearer(admin));
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(JSON.stringify(r.body)).toMatch(/contas a receber ou a pagar em aberto: inative o cadastro/);
    expect((await resumo(admin, fornecedor)).fornecedor).toBe(true);
  });
});

describe('Dashboard › financeiro do mês e "Contas vencendo hoje"', () => {
  let empD: EmpresaTeste;
  let adminD: string;
  let centro: string;
  let treinoD: string;
  let clienteD: string;
  let hojeD: string;
  let planosD: { receita: string; despesa: string };
  const plano = (tipo: 'receber' | 'pagar') => (tipo === 'pagar' ? planosD.despesa : planosD.receita);

  const painel = async (token: string, query: Record<string, string>) => {
    const r = await amb.http().get('/api/dashboard').query(query).set(bearer(token));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body as Dashboard;
  };

  beforeAll(async () => {
    // Uma empresa à parte: os números do mês não se misturam com as contas da ficha da pessoa.
    empD = await amb.criarEmpresa();
    adminD = await amb.entrar(empD.codigo, 'admin', empD.senha);
    centro = await criarLoja(empD.nomeBanco, 1, 'Loja Centro');
    treinoD = await criarLoja(empD.nomeBanco, 9, 'Loja Treino');
    await consultar(empD.nomeBanco, 'update lojas set treino = true where id = $1', [treinoD]);
    const contexto = amb.servicos.resolvedor.contexto(
      (await amb.servicos.resolvedor.porCodigo(empD.codigo))!,
    );
    hojeD = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
      amb.servicos.tenancy.cx().consulta((db) => lerHojeNaEmpresa(db)),
    );
    planosD = await planos(empD.nomeBanco);
    const r = await amb
      .http()
      .post('/api/pessoas')
      .set(bearer(adminD))
      .send({ nome: 'Cliente Painel', tipo: 'PF', categorias: ['cliente'] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    clienteD = r.body.id as string;
  });

  it('o mês passado: total, recebido, em aberto e atrasado por tipo; a loja de treino só com o filtro', async () => {
    const conta = (tipo: 'receber' | 'pagar', vencimento: string, valor: string, lojaId = centro) =>
      novaConta(adminD, tipo, {
        pessoaId: clienteD,
        lojaId,
        planoContasId: plano(tipo),
        dataLancamento: '2026-09-01',
        competencia: '2026-10-01',
        parcelas: [{ vencimento, valor }],
      });
    const caixa = (
      await umaLinha<{ id: string }>(
        empD.nomeBanco,
        `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
           values ('Caixa – Loja Centro', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text) returning id`,
        [centro],
      )
    ).id;
    const baixar = async (parcelaId: string, valorPago: string) => {
      const r = await amb
        .http()
        .post(`/api/contas-receber/parcelas/${parcelaId}/baixar`)
        .set(bearer(adminD))
        .send({ dataPagamento: '2026-10-20', contaCorrenteId: caixa, valorPago, juros: '0', multa: '0' });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    };
    await conta('receber', '2026-10-05', '100,00');
    const quitada = await conta('receber', '2026-10-10', '50,00');
    await baixar(quitada.parcelas[0]!.id, '50.00');
    const parcial = await conta('receber', '2026-10-15', '80,00');
    await baixar(parcial.parcelas[0]!.id, '30.00');
    await conta('receber', '2026-10-20', '40,00', treinoD);
    await conta('pagar', '2026-10-25', '70,00');
    // Fora do mês: não conta.
    await conta('receber', '2026-11-05', '999,00');

    const d = await painel(adminD, { mes: '2026-10' });
    expect(d.financeiro).toEqual({
      receber: { total: '230.00', recebido: '80.00', emAberto: '150.00', atrasado: '150.00' },
      pagar: { total: '70.00', pago: '0.00', emAberto: '70.00', atrasado: '70.00' },
    });
    expect((await painel(adminD, { mes: '2026-10', treino: 'incluir' })).financeiro!.receber).toEqual({
      total: '270.00',
      recebido: '80.00',
      emAberto: '190.00',
      atrasado: '190.00',
    });
    // A loja de treino escolhida no filtro aparece mesmo sendo de treino.
    expect((await painel(adminD, { mes: '2026-10', lojaId: treinoD })).financeiro!.receber.total).toBe(
      '40.00',
    );

    // Um mês no futuro: em aberto, sem atraso.
    await conta('receber', '2040-03-10', '25,00');
    expect((await painel(adminD, { mes: '2040-03' })).financeiro!.receber).toEqual({
      total: '25.00',
      recebido: '0.00',
      emAberto: '25.00',
      atrasado: '0.00',
    });
  });

  it('o painel "Contas vencendo hoje" (o hoje da loja da conta) e as permissões', async () => {
    const venceHoje = await novaConta(adminD, 'receber', {
      pessoaId: clienteD,
      planoContasId: plano('receber'),
      lojaId: centro,
      descricao: 'Fiado do balcão',
      dataLancamento: dia(-10, hojeD),
      parcelas: [
        { vencimento: hojeD, valor: '60,00' },
        { vencimento: dia(30, hojeD), valor: '60,00' },
      ],
    });
    await novaConta(adminD, 'receber', {
      pessoaId: clienteD,
      planoContasId: plano('receber'),
      lojaId: centro,
      dataLancamento: dia(-10, hojeD),
      parcelas: [{ vencimento: hojeD, valor: '15,00' }],
    });
    await novaConta(adminD, 'pagar', {
      pessoaId: clienteD,
      planoContasId: plano('pagar'),
      lojaId: centro,
      dataLancamento: dia(-10, hojeD),
      parcelas: [{ vencimento: hojeD, valor: '33,00' }],
    });
    // A de treino fica fora por padrão.
    await novaConta(adminD, 'receber', {
      pessoaId: clienteD,
      planoContasId: plano('receber'),
      lojaId: treinoD,
      dataLancamento: dia(-10, hojeD),
      parcelas: [{ vencimento: hojeD, valor: '99,00' }],
    });

    const d = await painel(adminD, {});
    expect(d.contasVencendoHoje!.receber).toMatchObject({ total: 2, saldo: '75.00' });
    expect(d.contasVencendoHoje!.receber!.recentes[0]).toEqual({
      parcelaId: venceHoje.parcelas[0]!.id,
      contaId: venceHoje.id,
      contaCodigo: venceHoje.codigo,
      pessoaNome: 'Cliente Painel',
      descricao: 'Fiado do balcão',
      numero: 1,
      quantidadeParcelas: 2,
      saldo: '60.00',
      lojaNome: 'Loja Centro',
    });
    expect(d.contasVencendoHoje!.pagar).toMatchObject({ total: 1, saldo: '33.00' });
    expect((await painel(adminD, { treino: 'incluir' })).contasVencendoHoje!.receber).toMatchObject({
      total: 3,
      saldo: '174.00',
    });

    // Só com o `contas_receber.ver`: o pagar não vem; sem nenhum dos dois, o painel inteiro não vem.
    await perfil(empD.nomeBanco, 'painel_receber', ['dashboard.ver', 'contas_receber.ver']);
    await criarUsuario(empD.nomeBanco, {
      login: 'painel1',
      perfil: 'painel_receber',
      lojas: [centro, treinoD],
    });
    const soReceber = await amb.entrar(empD.codigo, 'painel1', SENHA_TESTE);
    const s = await painel(soReceber, {});
    expect(s.contasVencendoHoje).toMatchObject({ receber: { total: 2 }, pagar: null });
    expect(s.financeiro).toBeNull();
    await perfil(empD.nomeBanco, 'painel_nada', ['dashboard.ver']);
    await criarUsuario(empD.nomeBanco, { login: 'painel2', perfil: 'painel_nada', lojas: [centro, treinoD] });
    const nada = await amb.entrar(empD.codigo, 'painel2', SENHA_TESTE);
    expect((await painel(nada, {})).contasVencendoHoje).toBeNull();
  });
});
