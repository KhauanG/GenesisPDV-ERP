/**
 * O rascunho da venda do ERP (Fase 3, F3-B56; ERP 15.4.2; D244, D246, D247, D249; README › decisão 283): criar, gravar e
 * excluir pela API com o número do caixa 0 (a corrida de dois rascunhos, a do rascunho com o "Nº da próxima venda", o
 * contador atrasado e a "Numeração própria"); o excluído não devolve o número nem aparece; o Vendedor termina o próprio
 * rascunho e recebe 403 no de outro; o `DELETE` só com `vendas.editar`; a loja não permitida; o preço, o combo e os
 * complementos refeitos pelo cadastro (a conta da tela é ignorada); o lote escolhido; o formulário de volta no detalhe;
 * a versão (409), também a composta (só as linhas mudam) e com dois `PUT` ao mesmo tempo; os produtos iguais pela
 * embalagem; o filtro Rascunho de um dia anterior e a data da criação na lista; nenhum relatório o conta; e os
 * triggers da 0035 (a venda do caixa finalizada continua imutável nos complementos, a do ERP finalizada libera só eles e
 * nunca o `valor_frete`, a cancelada não libera nada).
 */
import type { VendaDetalhe } from '@genesis/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  SENHA_TESTE,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let admin: string;
let gerente: string;
let vendedor1: string;
let vendedor2: string;
let loja1: string;
let loja2: string;
let loja3: string;
let un: string;
let dinheiro: string;
let cartao: string;
let vale: string;
let cliente: string;
const p = {
  cerveja: '',
  cerveja2: '',
  vinho: '',
  refri: '',
  salgado: '',
  kit: '',
  lanche: '',
  generico: '',
  molhoBbq: '',
  molhoAlho: '',
};
let posicaoBebida = '';
let posicaoSalgado = '';
let alternativaRefri = '';
let vinhoTinto = '';
let barrasTinto = '';
let loteCerveja = '';
let loteRefri = '';
let loteOutroEstoque = '';

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const hoje = () => new Date().toISOString().slice(0, 10);
const diasAtras = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

async function inserir(sql: string, params: unknown[] = []): Promise<string> {
  const [r] = await consultar<{ id: string }>(emp.nomeBanco, `${sql} returning id`, params);
  return r!.id;
}

const produto = (nome: string, preco: string, extras: Record<string, unknown> = {}) => {
  const colunas = ['nome', 'unidade_id', 'preco_venda', ...Object.keys(extras)];
  return inserir(
    `insert into produtos (${colunas.join(', ')}) values (${colunas.map((_, i) => `$${i + 1}`).join(', ')})`,
    [nome, un, preco, ...Object.values(extras)],
  );
};

const criar = (token: string, corpo: Record<string, unknown>) =>
  amb.http().post('/api/vendas').set(bearer(token)).send(corpo);
const gravar = (token: string, id: string, corpo: Record<string, unknown>) =>
  amb.http().put(`/api/vendas/${id}`).set(bearer(token)).send(corpo);
const detalhe = (token: string, id: string) => amb.http().get(`/api/vendas/${id}`).set(bearer(token));
const configurar = (valores: Record<string, unknown>, lojaId: string | null = null) =>
  amb.http().put('/api/configuracoes').set(bearer(admin)).send({ lojaId, valores });

async function criarOk(token: string, corpo: Record<string, unknown>): Promise<VendaDetalhe> {
  const r = await criar(token, corpo);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as VendaDetalhe;
}

const contador = async (lojaId: string) =>
  Number(
    (
      await consultar<{ n: string }>(
        emp.nomeBanco,
        `select n.ultimo_numero::text as n from numeracoes n join caixas c on c.id = n.caixa_id
          where n.tipo = 'venda' and c.loja_id = $1 and c.sistema and n.excluido_em is null`,
        [lojaId],
      )
    )[0]?.n ?? -1,
  );

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
  loja3 = await criarLoja(emp.nomeBanco, 3, 'Loja 3 - Relatorio');
  for (const l of [loja1, loja2, loja3])
    await consultar(emp.nomeBanco, 'insert into caixas (loja_id, numero, sistema) values ($1, 0, true)', [l]);
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  await criarUsuario(emp.nomeBanco, { login: 'gerente_b56', perfil: 'gerente', lojas: [loja1] });
  await criarUsuario(emp.nomeBanco, { login: 'vendedor1_b56', perfil: 'vendedor', lojas: [loja1] });
  await criarUsuario(emp.nomeBanco, { login: 'vendedor2_b56', perfil: 'vendedor', lojas: [loja1] });
  gerente = await amb.entrar(emp.codigo, 'gerente_b56', SENHA_TESTE);
  vendedor1 = await amb.entrar(emp.codigo, 'vendedor1_b56', SENHA_TESTE);
  vendedor2 = await amb.entrar(emp.codigo, 'vendedor2_b56', SENHA_TESTE);

  [{ id: un }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from unidades_medida where sigla = 'UN' and excluido_em is null",
  )) as [{ id: string }];
  [{ id: dinheiro }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'dinheiro' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  cartao = await inserir(
    `insert into formas_pagamento (descricao, tipo_forma, meio_pagamento_fiscal, permite_parcelar, parcelas_maximo)
     values ('Cartão parcelado B56', 'cartao_credito', '03', true, 6)`,
  );
  vale = await inserir(
    `insert into formas_pagamento (descricao, tipo_forma, meio_pagamento_fiscal) values ('Vale B56', 'vale', '99')`,
  );
  for (const f of [cartao, vale])
    await consultar(
      emp.nomeBanco,
      'insert into formas_pagamento_lojas (forma_pagamento_id, loja_id) values ($1, null)',
      [f],
    );
  cliente = await inserir("insert into pessoas (nome, tipo, desconto_pct) values ('Cliente B56', 'PF', 10)");

  p.cerveja = await produto('CERVEJA LATA B56', '5.00', { preco_atacado: '4.50', qtd_minima_atacado: '12' });
  p.cerveja2 = await produto('CERVEJA LONG NECK B56', '5.00');
  p.vinho = await produto('VINHO B56', '30.00', { tipo: 'com_variacoes' });
  vinhoTinto = await inserir("insert into produtos_variacoes (produto_id, nome) values ($1, 'TINTO')", [
    p.vinho,
  ]);
  barrasTinto = await inserir(
    "insert into produtos_codigos_barras (produto_id, variacao_id, codigo, tipo) values ($1, $2, 'B56TINTO', 'interno')",
    [p.vinho, vinhoTinto],
  );
  p.refri = await produto('REFRI LATA B56', '4.00');
  p.salgado = await produto('SALGADINHO B56', '8.00');
  p.kit = await produto('COMBO B56', '20.00', { tipo: 'kit' });
  p.lanche = await produto('LANCHE B56', '15.00', { tipo: 'com_complementos' });
  p.generico = await produto('DIVERSOS B56', '0', { generico: true });
  posicaoBebida = await inserir(
    `insert into produtos_componentes (produto_id, tipo, componente_id, quantidade, rotulo_posicao, permite_substituicao, ordem)
     values ($1, 'kit', $2, 2, 'Bebida', true, 1)`,
    [p.kit, p.cerveja],
  );
  posicaoSalgado = await inserir(
    `insert into produtos_componentes (produto_id, tipo, componente_id, quantidade, ordem) values ($1, 'kit', $2, 1, 2)`,
    [p.kit, p.salgado],
  );
  alternativaRefri = await inserir(
    `insert into produtos_componentes_alternativas (componente_id, produto_id, acrescimo, ordem) values ($1, $2, 1.00, 1)`,
    [posicaoBebida, p.refri],
  );
  const grupo = await inserir(
    `insert into produtos_grupos_complementos (produto_id, nome, minimo, maximo) values ($1, 'Molhos', 0, 2)`,
    [p.lanche],
  );
  p.molhoBbq = await inserir(
    `insert into produtos_complementos (grupo_id, descricao, preco_adicional, ordem) values ($1, 'Barbecue', 1.50, 1)`,
    [grupo],
  );
  p.molhoAlho = await inserir(
    `insert into produtos_complementos (grupo_id, descricao, preco_adicional, ordem) values ($1, 'Alho', 0, 2)`,
    [grupo],
  );
  // Lotes (MD 3.6.9): o da cerveja sem estoque, o do refri e o da cerveja em outro estoque (não o da loja 1).
  loteCerveja = await inserir(
    "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'L-123', '2027-03-31')",
    [p.cerveja],
  );
  loteRefri = await inserir("insert into produtos_lotes (produto_id, lote) values ($1, 'R-1')", [p.refri]);
  const [{ id: outroEstoque }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into estoques (nome) values ('Depósito B56') returning id",
  )) as [{ id: string }];
  loteOutroEstoque = await inserir(
    "insert into produtos_lotes (produto_id, estoque_id, lote) values ($1, $2, 'D-9')",
    [p.cerveja, outroEstoque],
  );
});

afterAll(async () => {
  await amb?.fechar();
});

describe('número do rascunho (caixa 0; F3-B12 + F3-B56)', () => {
  it('nasce rascunho no caixa 0, canal erp, operador = usuário, com o número do contador', async () => {
    const v = await criarOk(admin, { lojaId: loja1 });
    expect(v).toMatchObject({
      status: 'rascunho',
      canal: 'erp',
      numeroCaixa: 0,
      numero: 1,
      numeroExibicao: 'L01-C00-000001',
      total: '0.00',
      itens: [],
      pagamentos: [],
    });
    expect(v.versao).toBeGreaterThan(0);
    expect(await contador(loja1)).toBe(1);
    const [linha] = await consultar(
      emp.nomeBanco,
      'select tipo, operador_id, dia_operacional from vendas where id = $1',
      [v.id],
    );
    expect(linha).toMatchObject({ tipo: 'venda', dia_operacional: null });
    expect(
      (
        await consultar(
          emp.nomeBanco,
          "select 1 from auditoria where entidade = 'vendas' and acao = 'criar' and registro_id = $1",
          [v.id],
        )
      ).length,
    ).toBe(1);
  });

  it('dois rascunhos ao mesmo tempo e um rascunho com o "Nº da próxima venda": números distintos, nada repetido', async () => {
    const antes = await contador(loja1);
    const dois = await Promise.all([criar(admin, { lojaId: loja1 }), criar(admin, { lojaId: loja1 })]);
    expect(dois.map((r) => r.status)).toEqual([201, 201]);
    expect(dois.map((r) => (r.body as VendaDetalhe).numero).sort((a, b) => a - b)).toEqual([
      antes + 1,
      antes + 2,
    ]);
    expect(await contador(loja1)).toBe(antes + 2);

    expect((await configurar({ 'vendas.numeracao_propria': true })).status).toBe(200);
    try {
      const [rascunho, proximo] = await Promise.all([
        criar(admin, { lojaId: loja1 }),
        amb
          .http()
          .put(`/api/lojas/${loja1}/numeracao-venda-erp`)
          .set(bearer(admin))
          .send({ proximoNumero: 500 }),
      ]);
      expect(rascunho.status, JSON.stringify(rascunho.body)).toBe(201);
      expect(proximo.status, JSON.stringify(proximo.body)).toBe(200);
      // Em qualquer ordem: o rascunho antes leva antes+3 e o contador vai a 499; depois, leva 500.
      const n = (rascunho.body as VendaDetalhe).numero;
      expect([antes + 3, 500]).toContain(n);
      expect(await contador(loja1)).toBe(n === 500 ? 500 : 499);
      const seguinte = await criarOk(admin, { lojaId: loja1 });
      expect(seguinte.numero).toBe(n === 500 ? 501 : 500);
      // O contador acompanha o maior número gravado no caixa 0 (o próximo rascunho não repete nenhum).
      const [{ maior }] = (await consultar<{ maior: string }>(
        emp.nomeBanco,
        'select max(numero)::text as maior from vendas where loja_id = $1 and numero_caixa = 0',
        [loja1],
      )) as [{ maior: string }];
      expect(Number(maior)).toBe(seguinte.numero);
      expect(await contador(loja1)).toBe(seguinte.numero);
    } finally {
      await configurar({ 'vendas.numeracao_propria': false });
    }
  });

  it('"Numeração própria": o número definido vale para o rascunho; contador atrasado não repete número', async () => {
    // O teste liga a chave e a desliga no fim, sem depender do anterior (rodado sozinho com `-t` também passa).
    expect((await configurar({ 'vendas.numeracao_propria': true })).status).toBe(200);
    try {
      const ok = await amb
        .http()
        .put(`/api/lojas/${loja2}/numeracao-venda-erp`)
        .set(bearer(admin))
        .send({ proximoNumero: 100 });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect((await criarOk(admin, { lojaId: loja2 })).numeroExibicao).toBe('L02-C00-000100');
      // Uma venda do caixa 0 acima do contador (100): o próximo rascunho vem depois dela.
      await consultar(
        emp.nomeBanco,
        `insert into vendas (numero, numero_exibicao, loja_id, caixa_id, numero_caixa, tipo, canal, operador_id, iniciada_em)
         select 777, 'L02-C00-000777', $1, c.id, 0, 'venda', 'erp', (select id from usuarios where login = 'admin'), now()
           from caixas c where c.loja_id = $1 and c.sistema`,
        [loja2],
      );
      expect((await criarOk(admin, { lojaId: loja2 })).numero).toBe(778);
      expect(await contador(loja2)).toBe(778);
    } finally {
      await configurar({ 'vendas.numeracao_propria': false });
    }
  });

  it('o rascunho excluído não devolve o número e não aparece em lista, detalhe nem relatório', async () => {
    const v = await criarOk(admin, { lojaId: loja3, itens: [{ produtoId: p.cerveja, quantidade: '2' }] });
    const del = await amb.http().delete(`/api/vendas/${v.id}`).set(bearer(admin));
    expect(del.status, JSON.stringify(del.body)).toBe(204);
    expect((await detalhe(admin, v.id)).status).toBe(404);
    expect((await amb.http().delete(`/api/vendas/${v.id}`).set(bearer(admin))).status).toBe(404);
    const lista = await amb
      .http()
      .get('/api/vendas')
      .query({ situacao: 'rascunho', lojaId: loja3, dataInicial: diasAtras(1), dataFinal: hoje() })
      .set(bearer(admin));
    expect(lista.status, JSON.stringify(lista.body)).toBe(200);
    expect(lista.body.itens).toEqual([]);
    const seguinte = await criarOk(admin, {
      lojaId: loja3,
      itens: [{ produtoId: p.cerveja, quantidade: '3' }],
    });
    expect(seguinte.numero).toBe(v.numero + 1);
    // Nenhum relatório conta o rascunho vivo: a listagem "Todas" e o Vendas geral da loja ficam vazios.
    const todas = await amb
      .http()
      .get('/api/vendas')
      .query({ lojaId: loja3, dataInicial: diasAtras(1), dataFinal: hoje() })
      .set(bearer(admin));
    expect(todas.body.itens).toEqual([]);
    const geral = await amb
      .http()
      .get('/api/relatorios/vendas-geral')
      .query({ dataInicial: diasAtras(1), dataFinal: hoje(), lojaIds: loja3 })
      .set(bearer(admin));
    expect(geral.status, JSON.stringify(geral.body)).toBe(200);
    expect(geral.body.resumo.quantidade).toBe(0);
    expect(
      (
        await consultar(
          emp.nomeBanco,
          "select 1 from auditoria where entidade = 'vendas' and acao = 'excluir' and registro_id = $1",
          [v.id],
        )
      ).length,
    ).toBe(1);
  });

  it('o filtro Rascunho pelo dia da criação (um dia anterior); "Todas" não traz o rascunho', async () => {
    const v = await criarOk(admin, { lojaId: loja1 });
    await consultar(
      emp.nomeBanco,
      "update vendas set iniciada_em = now() - interval '3 days' where id = $1",
      [v.id],
    );
    const lista = (situacao: string, de: string, ate: string) =>
      amb
        .http()
        .get('/api/vendas')
        .query({ situacao, lojaId: loja1, dataInicial: de, dataFinal: ate })
        .set(bearer(admin));
    const r = await lista('rascunho', diasAtras(4), diasAtras(2));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.itens.map((x: { id: string }) => x.id)).toContain(v.id);
    expect(r.body.itens.every((x: { status: string }) => x.status === 'rascunho')).toBe(true);
    // A lista traz a data da criação (`iniciadaEm`), a mesma que o período filtra; finalização e dia ficam nulos.
    const linha = r.body.itens.find((x: { id: string }) => x.id === v.id);
    expect(linha).toMatchObject({ finalizadaEm: null, diaOperacional: null });
    expect(Date.now() - Date.parse(linha.iniciadaEm)).toBeGreaterThan(2.9 * 86_400_000);
    expect(
      (await lista('rascunho', hoje(), hoje())).body.itens.map((x: { id: string }) => x.id),
    ).not.toContain(v.id);
    expect(
      (await lista('todas', diasAtras(4), hoje())).body.itens.map((x: { id: string }) => x.id),
    ).not.toContain(v.id);
  });
});

describe('gravação: o servidor refaz a conta pelo cadastro (F3-B54)', () => {
  it('preço, atacado, complementos e combo pelo cadastro; a conta da tela é ignorada', async () => {
    const v = await criarOk(admin, { lojaId: loja1 });
    const r = await gravar(admin, v.id, {
      versao: v.versao,
      clienteId: cliente,
      itens: [
        // Os campos de conta da tela (preço, total) não fazem parte do contrato: somem na validação.
        { produtoId: p.cerveja, quantidade: '12', precoUnitario: '0.01', valorBruto: '0.12' },
        { produtoId: p.lanche, quantidade: '1', complementos: [p.molhoBbq, p.molhoAlho] },
        {
          produtoId: p.kit,
          quantidade: '1',
          combo: [{ componenteId: posicaoBebida, alternativaId: alternativaRefri }],
        },
      ],
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '10.00' }],
      total: '1.00',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = r.body as VendaDetalhe;
    // 12 × 4,50 (atacado a partir de 12) = 54,00; lanche 15,00 + 1,50 = 16,50; combo 20,00 + 1,00 = 21,00.
    expect(
      d.itens.map((i) => [i.descricao, i.quantidade, i.precoUnitario, i.origemPreco, i.valorBruto]),
    ).toEqual([
      ['CERVEJA LATA B56', '12.000', '4.5000', 'atacado', '54.00'],
      ['LANCHE B56', '1.000', '16.5000', 'varejo', '16.50'],
      ['REFRI LATA B56', '2.000', expect.any(String), 'kit_rateio', expect.any(String)],
      ['SALGADINHO B56', '1.000', expect.any(String), 'kit_rateio', expect.any(String)],
    ]);
    const combo = d.itens.filter((i) => i.kitGrupoId);
    expect(new Set(combo.map((i) => i.kitGrupoId)).size).toBe(1);
    expect(combo.reduce((t, i) => t + Number(i.valorBruto), 0).toFixed(2)).toBe('21.00');
    expect(combo[0]).toMatchObject({
      kitProdutoId: p.kit,
      kitAlternativaId: alternativaRefri,
      kitAcrescimo: '1.0000',
    });
    expect(d.itens[1]!.complementos.map((c) => [c.grupoNome, c.descricao, c.precoAdicional])).toEqual([
      ['Molhos', 'Barbecue', '1.5000'],
      ['Molhos', 'Alho', '0.0000'],
    ]);
    // O desconto padrão do cliente (10%) entra sozinho, com a origem `cliente`.
    expect(d).toMatchObject({
      subtotalBruto: '91.50',
      descontoTotal: '9.15',
      descontoTotalOrigem: 'cliente',
      clienteDescontoPct: '10.0000',
      total: '82.35',
      qtdItens: 4,
    });
    expect(d.pagamentos).toMatchObject([{ status: 'pendente', valor: '10.00', parcelas: 1 }]);
    expect(d.versao).toBeGreaterThan(v.versao);

    // A versão lida antes vira 409; a tela tira o desconto do cliente e grava de novo com a versão nova.
    const velho = await gravar(admin, v.id, { versao: v.versao });
    expect(velho.status).toBe(409);
    expect(velho.body.codigo).toBe('CONFLITO_VERSAO');
    const sem = await gravar(admin, v.id, {
      versao: d.versao,
      clienteId: cliente,
      descontoCliente: false,
      itens: [{ produtoId: p.cerveja, quantidade: '2' }],
    });
    expect(sem.status, JSON.stringify(sem.body)).toBe(200);
    expect(sem.body).toMatchObject({
      total: '10.00',
      descontoTotal: '0.00',
      descontoTotalOrigem: null,
      pagamentos: [],
    });
    expect(sem.body.itens).toHaveLength(1);
    expect(sem.body.versao).toBeGreaterThan(d.versao);
    // A role do runtime não apaga: a posição 1 foi reaproveitada (o mesmo id) e o que sobrou ficou excluído
    // logicamente (as linhas 2 a 4, os complementos e o pagamento), fora do detalhe.
    expect(sem.body.itens[0].id).toBe(d.itens[0]!.id);
    const vivas = await consultar<{ tabela: string; vivas: number; excluidas: number }>(
      emp.nomeBanco,
      `select 'itens' as tabela, count(*) filter (where excluido_em is null)::int as vivas,
              count(*) filter (where excluido_em is not null)::int as excluidas
         from itens_venda where venda_id = $1
       union all
       select 'complementos', count(*) filter (where c.excluido_em is null)::int,
              count(*) filter (where c.excluido_em is not null)::int
         from itens_venda_complementos c join itens_venda i on i.id = c.item_venda_id where i.venda_id = $1
       union all
       select 'pagamentos', count(*) filter (where excluido_em is null)::int,
              count(*) filter (where excluido_em is not null)::int
         from pagamentos_venda where venda_id = $1`,
      [v.id],
    );
    expect(vivas).toEqual([
      { tabela: 'itens', vivas: 1, excluidas: 3 },
      { tabela: 'complementos', vivas: 0, excluidas: 2 },
      { tabela: 'pagamentos', vivas: 0, excluidas: 1 },
    ]);
    // Voltar a crescer revive as posições excluídas (o `uq_itens_venda_sequencia` não é parcial).
    const cresce = await gravar(admin, v.id, {
      versao: sem.body.versao,
      itens: [
        { produtoId: p.cerveja, quantidade: '1' },
        { produtoId: p.lanche, quantidade: '1', complementos: [p.molhoAlho] },
      ],
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '1.00' }],
    });
    expect(cresce.status, JSON.stringify(cresce.body)).toBe(200);
    expect(cresce.body.itens.map((i: { descricao: string }) => i.descricao)).toEqual([
      'CERVEJA LATA B56',
      'LANCHE B56',
    ]);
    expect(cresce.body.itens[1].complementos).toMatchObject([{ descricao: 'Alho' }]);
    expect(cresce.body.pagamentos).toMatchObject([{ valor: '1.00', status: 'pendente' }]);
  });

  it('combo adulterado (alternativa de outra posição), complemento de outro produto e forma do caixa: 422', async () => {
    const v = await criarOk(admin, { lojaId: loja1 });
    const casos: Record<string, unknown>[] = [
      {
        itens: [
          {
            produtoId: p.kit,
            quantidade: '1',
            combo: [{ componenteId: posicaoSalgado, alternativaId: alternativaRefri }],
          },
        ],
      },
      { itens: [{ produtoId: p.cerveja, quantidade: '1', complementos: [p.molhoBbq] }] },
      { itens: [{ produtoId: p.lanche, quantidade: '1', complementos: [p.molhoBbq, p.molhoBbq] }] },
      { itens: [{ produtoId: p.cerveja, quantidade: '1.5' }] },
      { itens: [{ produtoId: p.generico, quantidade: '1' }] },
      {
        itens: [{ produtoId: p.cerveja, quantidade: '1' }],
        pagamentos: [{ formaPagamentoId: vale, valor: '5.00' }],
      },
      {
        itens: [{ produtoId: p.cerveja, quantidade: '1' }],
        pagamentos: [{ formaPagamentoId: dinheiro, valor: '5.00', parcelas: 2 }],
      },
    ];
    for (const c of casos) {
      const r = await gravar(admin, v.id, { versao: v.versao, ...c });
      expect(r.status, JSON.stringify([c, r.body])).toBe(422);
    }
    // O genérico com o preço digitado e o cartão em 3 vezes (o preço parcelado não existe: fica o varejo).
    const ok = await gravar(admin, v.id, {
      versao: v.versao,
      itens: [{ produtoId: p.generico, quantidade: '2', precoManual: '3,25' }],
      pagamentos: [
        {
          formaPagamentoId: cartao,
          valor: '6.50',
          parcelas: 2,
          vencimentos: [
            { vencimento: '2027-01-10', valor: '3.25' },
            { vencimento: '2027-02-10', valor: '3.25' },
          ],
        },
      ],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ total: '6.50', tipoPreco: 'parcelado', qtdParcelas: 2 });
    expect(ok.body.itens[0]).toMatchObject({ origemPreco: 'manual', precoUnitario: '3.2500' });
    expect(ok.body.pagamentos[0].vencimentos).toEqual([
      { numero: 1, vencimento: '2027-01-10', valor: '3.25' },
      { numero: 2, vencimento: '2027-02-10', valor: '3.25' },
    ]);
  });

  it('"Permitir produtos iguais" = Não recusa o mesmo produto em duas linhas', async () => {
    const v = await criarOk(admin, { lojaId: loja1 });
    const corpo = {
      versao: v.versao,
      itens: [
        { produtoId: p.cerveja, quantidade: '1' },
        { produtoId: p.cerveja, quantidade: '2' },
      ],
    };
    expect((await gravar(admin, v.id, corpo)).status).toBe(200);
    expect((await configurar({ 'vendas.permite_produtos_iguais': false })).status).toBe(200);
    const atual = (await detalhe(admin, v.id)).body as VendaDetalhe;
    try {
      const r = await gravar(admin, v.id, { ...corpo, versao: atual.versao });
      expect(r.status).toBe(422);
      expect(r.body.mensagem).toContain('já está na venda');
      // A mesma variação numa linha explícita e na outra só pela embalagem (o código de barras da variação) também.
      const pelaEmbalagem = await gravar(admin, v.id, {
        versao: atual.versao,
        itens: [
          { produtoId: p.vinho, variacaoId: vinhoTinto, quantidade: '1' },
          { produtoId: p.vinho, codigoBarrasId: barrasTinto, quantidade: '1' },
        ],
      });
      expect(pelaEmbalagem.status, JSON.stringify(pelaEmbalagem.body)).toBe(422);
      expect(pelaEmbalagem.body.mensagem).toContain('Item 2: VINHO B56 já está na venda');
    } finally {
      await configurar({ 'vendas.permite_produtos_iguais': true });
    }
    // Com a chave ligada, as duas linhas passam e a segunda sai com a variação da embalagem.
    const ok = await gravar(admin, v.id, {
      versao: atual.versao,
      itens: [
        { produtoId: p.vinho, variacaoId: vinhoTinto, quantidade: '1' },
        { produtoId: p.vinho, codigoBarrasId: barrasTinto, quantidade: '1' },
      ],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.itens.map((i: { variacaoId: string }) => i.variacaoId)).toEqual([vinhoTinto, vinhoTinto]);
  });

  it('a versão composta: tirar o complemento de R$ 0,00 ou trocar por um produto do mesmo preço muda a versão', async () => {
    const v = await criarOk(admin, {
      lojaId: loja1,
      itens: [{ produtoId: p.lanche, quantidade: '1', complementos: [p.molhoBbq, p.molhoAlho] }],
    });
    const versaoVenda = async () =>
      Number(
        (
          await consultar<{ versao: string }>(
            emp.nomeBanco,
            'select versao::text from vendas where id = $1',
            [v.id],
          )
        )[0]!.versao,
      );
    const cabecalho = await versaoVenda();
    // Sem o Alho (R$ 0,00): o mesmo total, a mesma quantidade e o mesmo usuário, o cabeçalho não muda.
    const semAlho = await gravar(admin, v.id, {
      versao: v.versao,
      itens: [{ produtoId: p.lanche, quantidade: '1', complementos: [p.molhoBbq] }],
    });
    expect(semAlho.status, JSON.stringify(semAlho.body)).toBe(200);
    expect(semAlho.body.total).toBe(v.total);
    expect(await versaoVenda()).toBe(cabecalho);
    expect(semAlho.body.versao).toBeGreaterThan(v.versao);
    expect((await gravar(admin, v.id, { versao: v.versao })).status).toBe(409);

    // Trocar a cerveja pela long neck (R$ 5,00 as duas): de novo só as linhas mudam.
    const comCerveja = await gravar(admin, v.id, {
      versao: semAlho.body.versao,
      itens: [{ produtoId: p.cerveja, quantidade: '1' }],
    });
    expect(comCerveja.status, JSON.stringify(comCerveja.body)).toBe(200);
    const antes = await versaoVenda();
    const trocada = await gravar(admin, v.id, {
      versao: comCerveja.body.versao,
      itens: [{ produtoId: p.cerveja2, quantidade: '1' }],
    });
    expect(trocada.status, JSON.stringify(trocada.body)).toBe(200);
    expect(trocada.body.total).toBe(comCerveja.body.total);
    expect(await versaoVenda()).toBe(antes);
    expect(trocada.body.versao).toBeGreaterThan(comCerveja.body.versao);
    const velho = await gravar(admin, v.id, {
      versao: comCerveja.body.versao,
      itens: [{ produtoId: p.cerveja, quantidade: '1' }],
    });
    expect(velho.status).toBe(409);
    expect(velho.body.codigo).toBe('CONFLITO_VERSAO');
  });

  it('dois PUT ao mesmo tempo com a mesma versão, mudando só as linhas: um grava e o outro recebe 409', async () => {
    // Os dois trocam só a linha (R$ 5,00 nos dois produtos, o mesmo usuário): o cabeçalho não muda e só a versão
    // composta, lida depois da trava, pega a gravação que terminou enquanto a outra esperava.
    const v = await criarOk(admin, { lojaId: loja1, itens: [{ produtoId: p.cerveja, quantidade: '1' }] });
    for (let rodada = 0; rodada < 3; rodada++) {
      const atual = (await detalhe(admin, v.id)).body as VendaDetalhe;
      const [a, b] = await Promise.all([
        gravar(admin, v.id, { versao: atual.versao, itens: [{ produtoId: p.cerveja2, quantidade: '1' }] }),
        gravar(admin, v.id, { versao: atual.versao, itens: [{ produtoId: p.cerveja, quantidade: '1' }] }),
      ]);
      expect(
        [a.status, b.status].sort((x, y) => x - y),
        JSON.stringify([a.body, b.body]),
      ).toEqual([200, 409]);
    }
  });

  it('o lote escolhido: conferido (produto, variação e estoque da loja) e gravado no item', async () => {
    const v = await criarOk(admin, { lojaId: loja1 });
    const r = await gravar(admin, v.id, {
      versao: v.versao,
      itens: [{ produtoId: p.cerveja, quantidade: '2', loteId: loteCerveja }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.itens[0]).toMatchObject({ loteId: loteCerveja, lote: 'L-123', validadeLote: '2027-03-31' });
    const [linha] = await consultar(
      emp.nomeBanco,
      'select lote_id, lote, validade_lote::text as validade from itens_venda where venda_id = $1 and excluido_em is null',
      [v.id],
    );
    expect(linha).toEqual({ lote_id: loteCerveja, lote: 'L-123', validade: '2027-03-31' });
    // Reaberto e gravado de novo sem lote: a posição regravada perde o lote.
    const sem = await gravar(admin, v.id, {
      versao: r.body.versao,
      itens: [{ produtoId: p.cerveja, quantidade: '2' }],
    });
    expect(sem.status, JSON.stringify(sem.body)).toBe(200);
    expect(sem.body.itens[0]).toMatchObject({ loteId: null, lote: null, validadeLote: null });
    const casos: [Record<string, unknown>, string][] = [
      [{ produtoId: p.cerveja, quantidade: '1', loteId: loteRefri }, 'não é deste produto'],
      [{ produtoId: p.cerveja, quantidade: '1', loteId: loteOutroEstoque }, 'outro estoque'],
      [
        { produtoId: p.cerveja, quantidade: '1', loteId: '01928f3a-0000-7000-8000-00000000b56f' },
        'lote não encontrado',
      ],
      [
        { produtoId: p.kit, quantidade: '1', loteId: loteCerveja },
        'o combo não tem variação, embalagem nem lote',
      ],
    ];
    for (const [item, mensagem] of casos) {
      const e = await gravar(admin, v.id, { versao: sem.body.versao, itens: [item] });
      expect(e.status, JSON.stringify([item, e.body])).toBe(422);
      expect(e.body.mensagem).toContain(mensagem);
    }
  });

  it('o lote inativo e o vencido (validade antes de hoje no fuso da loja) são recusados; o que vence hoje passa (decisão 288)', async () => {
    const [{ hoje, ontem }] = (await consultar<{ hoje: string; ontem: string }>(
      emp.nomeBanco,
      `select (now() at time zone fuso_horario)::date::text as hoje,
              ((now() at time zone fuso_horario)::date - 1)::text as ontem
         from lojas where id = $1`,
      [loja1],
    )) as [{ hoje: string; ontem: string }];
    const vencido = await inserir(
      "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'L-VENCIDO', $2)",
      [p.cerveja, ontem],
    );
    const venceHoje = await inserir(
      "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'L-HOJE', $2)",
      [p.cerveja, hoje],
    );
    const inativo = await inserir(
      "insert into produtos_lotes (produto_id, lote, validade, ativo) values ($1, 'L-INATIVO', '2099-12-31', false)",
      [p.cerveja],
    );
    const v = await criarOk(admin, { lojaId: loja1 });
    const ok = await gravar(admin, v.id, {
      versao: v.versao,
      itens: [{ produtoId: p.cerveja, quantidade: '1', loteId: venceHoje }],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.itens[0]).toMatchObject({ loteId: venceHoje, lote: 'L-HOJE' });
    const dia = ontem.split('-').reverse().join('/');
    for (const [loteId, mensagem] of [
      [vencido, `o lote L-VENCIDO venceu em ${dia}: escolha outro lote`],
      [inativo, 'o lote L-INATIVO está inativo'],
    ] as const) {
      const e = await gravar(admin, v.id, {
        versao: ok.body.versao,
        itens: [{ produtoId: p.cerveja, quantidade: '1', loteId }],
      });
      expect(e.status, JSON.stringify(e.body)).toBe(422);
      expect(e.body.mensagem).toContain(`Item 1: ${mensagem}`);
    }
    // O Finalizar refaz a gravação: o lote que venceu (ou foi inativado) depois de gravado também é recusado.
    await consultar(emp.nomeBanco, 'update produtos_lotes set validade = $2 where id = $1', [
      venceHoje,
      ontem,
    ]);
    const fin = await amb
      .http()
      .post(`/api/vendas/${v.id}/finalizar`)
      .set(bearer(admin))
      .send({
        versao: ok.body.versao,
        itens: [{ produtoId: p.cerveja, quantidade: '1', loteId: venceHoje }],
      });
    expect(fin.status, JSON.stringify(fin.body)).toBe(422);
    expect(fin.body.mensagem).toContain('o lote L-HOJE venceu');
    // A prévia da tela marca o vencido (a tela não o oferece) e nem traz o inativo.
    const pr = await amb
      .http()
      .post('/api/vendas/previa')
      .set(bearer(admin))
      .send({ lojaId: loja1, itens: [{ produtoId: p.cerveja, quantidade: '1' }] });
    expect(pr.status, JSON.stringify(pr.body)).toBe(200);
    const lotes = (
      pr.body.produtos as Array<{ id: string; lotes: Array<{ lote: string; vencido: boolean }> }>
    ).find((x) => x.id === p.cerveja)!.lotes;
    expect(lotes.find((l) => l.lote === 'L-VENCIDO')).toMatchObject({ vencido: true });
    expect(lotes.find((l) => l.lote === 'L-123')).toMatchObject({ vencido: false });
    expect(lotes.some((l) => l.lote === 'L-INATIVO')).toBe(false);
  });

  it('o formulário volta no detalhe: o desconto do cliente ligado ou retirado, o do operador e o acréscimo como digitados', async () => {
    const v = await criarOk(admin, { lojaId: loja1 });
    expect(v.formularioRascunho).toEqual({
      descontoCliente: true,
      descontoTotal: null,
      acrescimoTotal: null,
    });
    // 25 × R$ 4,00 = R$ 100,00 com o cliente de 10% e mais R$ 5,00 do operador: a venda grava só a soma (15,00, origem `operador`).
    const ambos = await gravar(admin, v.id, {
      versao: v.versao,
      clienteId: cliente,
      itens: [{ produtoId: p.refri, quantidade: '25' }],
      descontoTotal: { valor: '5' },
      acrescimoTotal: { percentual: '10' },
    });
    expect(ambos.status, JSON.stringify(ambos.body)).toBe(200);
    expect(ambos.body).toMatchObject({
      subtotalBruto: '100.00',
      descontoTotal: '15.00',
      descontoTotalOrigem: 'operador',
    });
    expect(ambos.body.formularioRascunho).toEqual({
      descontoCliente: true,
      descontoTotal: { valor: '5' },
      acrescimoTotal: { percentual: '10' },
    });
    // O desconto do cliente retirado e R$ 15,00 do operador: o mesmo cabeçalho, o formulário diferente.
    const retirado = await gravar(admin, v.id, {
      versao: ambos.body.versao,
      clienteId: cliente,
      descontoCliente: false,
      itens: [{ produtoId: p.refri, quantidade: '25' }],
      descontoTotal: { valor: '15' },
      acrescimoTotal: { percentual: '10' },
    });
    expect(retirado.status, JSON.stringify(retirado.body)).toBe(200);
    expect(retirado.body).toMatchObject({ descontoTotal: '15.00', descontoTotalOrigem: 'operador' });
    expect(retirado.body.formularioRascunho).toMatchObject({
      descontoCliente: false,
      descontoTotal: { valor: '15' },
    });
    // A aba Complementos (outra auditoria `editar`, sem o formulário) não apaga o que o detalhe devolve.
    const comp = await amb
      .http()
      .put(`/api/vendas/${v.id}/complementos`)
      .set(bearer(admin))
      .send({ observacao: 'x', versao: retirado.body.versao });
    expect(comp.status, JSON.stringify(comp.body)).toBe(200);
    expect(comp.body.formularioRascunho).toEqual(retirado.body.formularioRascunho);
  });
});

describe('permissões (D244) e loja', () => {
  it('o Vendedor termina o próprio rascunho e recebe 403 no de outro; o gerente mexe em qualquer um', async () => {
    const meu = await criarOk(vendedor1, {
      lojaId: loja1,
      itens: [{ produtoId: p.cerveja, quantidade: '1' }],
    });
    const r = await gravar(vendedor1, meu.id, {
      versao: meu.versao,
      itens: [{ produtoId: p.cerveja, quantidade: '2' }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const outro = await gravar(vendedor2, meu.id, { versao: r.body.versao });
    expect(outro.status).toBe(403);
    expect((await amb.http().delete(`/api/vendas/${meu.id}`).set(bearer(vendedor2))).status).toBe(403);
    expect(
      (
        await amb
          .http()
          .put(`/api/vendas/${meu.id}/complementos`)
          .set(bearer(vendedor2))
          .send({ versao: r.body.versao })
      ).status,
    ).toBe(403);
    // Sem `vendas.alterar_preco` nem `vendas.desconto_acima_limite` (limite 0%): 403 no preço e no desconto.
    const preco = await gravar(vendedor1, meu.id, {
      versao: r.body.versao,
      itens: [{ produtoId: p.cerveja, quantidade: '1', precoManual: '4.00' }],
    });
    expect(preco.status).toBe(403);
    const desconto = await gravar(vendedor1, meu.id, {
      versao: r.body.versao,
      itens: [{ produtoId: p.cerveja, quantidade: '2' }],
      descontoTotal: { valor: '1.00' },
    });
    expect(desconto.status).toBe(403);
    const ger = await gravar(gerente, meu.id, {
      versao: r.body.versao,
      itens: [{ produtoId: p.cerveja, quantidade: '2', precoManual: '4.00' }],
      descontoTotal: { valor: '1.00' },
    });
    expect(ger.status, JSON.stringify(ger.body)).toBe(200);
    expect(ger.body).toMatchObject({ total: '7.00', operadorNome: 'VENDEDOR1_B56' });
    expect((await amb.http().delete(`/api/vendas/${meu.id}`).set(bearer(vendedor1))).status).toBe(204);
  });

  it('o DELETE pede vendas.editar (ou vendas.criar no próprio), não vendas.ver (D244)', async () => {
    for (const [chave, permissoes] of [
      ['b56_limpa', ['vendas.editar']],
      ['b56_so_ver', ['vendas.ver']],
    ] as const) {
      const [{ id }] = (await consultar<{ id: string }>(
        emp.nomeBanco,
        'insert into perfis (nome, descricao, chave_sistema) values ($1, $2, $1) returning id',
        [chave, 'teste B56'],
      )) as [{ id: string }];
      for (const permissao of permissoes)
        await consultar(
          emp.nomeBanco,
          'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)',
          [id, permissao],
        );
      await criarUsuario(emp.nomeBanco, { login: `${chave}_u`, perfil: chave, lojas: [loja1] });
    }
    const limpa = await amb.entrar(emp.codigo, 'b56_limpa_u', SENHA_TESTE);
    const soVer = await amb.entrar(emp.codigo, 'b56_so_ver_u', SENHA_TESTE);
    const v = await criarOk(admin, { lojaId: loja1 });
    expect((await amb.http().delete(`/api/vendas/${v.id}`).set(bearer(soVer))).status).toBe(403);
    const del = await amb.http().delete(`/api/vendas/${v.id}`).set(bearer(limpa));
    expect(del.status, JSON.stringify(del.body)).toBe(204);
  });

  it('loja fora das permitidas: 403 ao criar e 404 ao mexer no rascunho de lá', async () => {
    expect((await criar(vendedor1, { lojaId: loja2 })).status).toBe(403);
    const la = await criarOk(admin, { lojaId: loja2 });
    expect((await gravar(gerente, la.id, { versao: la.versao })).status).toBe(404);
    expect((await detalhe(gerente, la.id)).status).toBe(404);
    expect((await amb.http().delete(`/api/vendas/${la.id}`).set(bearer(gerente))).status).toBe(404);
  });
});

describe('aba Complementos e os triggers da 0035 (D247)', () => {
  const complementos = {
    dataEntrega: '2027-01-15',
    observacao: 'Entregar pela manhã',
    freteModalidade: '0',
    freteTipo: 'entrega_propria',
    volumes: [{ quantidade: 2, especie: 'CAIXA', pesoBruto: '10,5' }],
  };

  async function vendaFechada(canal: 'erp' | 'pdv'): Promise<string> {
    const v = await criarOk(admin, { lojaId: loja1, itens: [{ produtoId: p.cerveja, quantidade: '1' }] });
    await consultar(
      emp.nomeBanco,
      "update vendas set canal = $2, status = 'finalizada', finalizada_em = now(), dia_operacional = current_date where id = $1",
      [v.id, canal],
    );
    return v.id;
  }
  const imutavel = { message: expect.stringContaining('DOCUMENTO_IMUTAVEL') };

  it('no rascunho e na venda do ERP finalizada a rota grava; na do caixa e na cancelada, não', async () => {
    const v = await criarOk(admin, { lojaId: loja1 });
    const r = await amb
      .http()
      .put(`/api/vendas/${v.id}/complementos`)
      .set(bearer(admin))
      .send({ ...complementos, versao: v.versao });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.complementos).toMatchObject({
      dataEntrega: '2027-01-15',
      freteModalidade: '0',
      volumes: [{ quantidade: 2, especie: 'CAIXA', pesoBruto: '10.500', pesoLiquido: null }],
    });
    const erp = await vendaFechada('erp');
    const d = (await detalhe(admin, erp)).body as VendaDetalhe;
    const ok = await amb
      .http()
      .put(`/api/vendas/${erp}/complementos`)
      .set(bearer(admin))
      .send({ ...complementos, versao: d.versao });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // O PUT do rascunho na venda finalizada é recusado (só os complementos mudam).
    expect((await gravar(admin, erp, { versao: ok.body.versao })).status).toBe(422);
    const pdv = await vendaFechada('pdv');
    const dp = (await detalhe(admin, pdv)).body as VendaDetalhe;
    expect(
      (
        await amb
          .http()
          .put(`/api/vendas/${pdv}/complementos`)
          .set(bearer(admin))
          .send({ ...complementos, versao: dp.versao })
      ).status,
    ).toBe(422);
  });

  it('trigger: PDV finalizada imutável nas colunas; ERP finalizada só elas (nunca valor_frete); ERP cancelada nada', async () => {
    const pdv = await vendaFechada('pdv');
    for (const set of [
      "observacao = 'x'",
      "data_entrega = '2027-01-01'",
      "frete_tipo = 'retirada'",
      `volumes = '[{"quantidade": 1}]'::jsonb`,
      'transportadora_id = $2',
    ])
      await expect(
        consultar(
          emp.nomeBanco,
          `update vendas set ${set} where id = $1`,
          set.includes('$2') ? [pdv, cliente] : [pdv],
        ),
        set,
      ).rejects.toMatchObject(imutavel);

    const erp = await vendaFechada('erp');
    await consultar(
      emp.nomeBanco,
      `update vendas set observacao = 'ok', observacao_nfe = 'nfe', data_entrega = '2027-02-01', frete_modalidade = '9',
              frete_tipo = 'retirada', volumes = '[]'::jsonb where id = $1`,
      [erp],
    );
    await expect(
      consultar(emp.nomeBanco, 'update vendas set valor_frete = 5 where id = $1', [erp]),
    ).rejects.toMatchObject(imutavel);
    await expect(
      consultar(emp.nomeBanco, 'update vendas set total = 1 where id = $1', [erp]),
    ).rejects.toMatchObject(imutavel);

    await consultar(
      emp.nomeBanco,
      "update vendas set status = 'cancelada', cancelada_em = now(), motivo_cancelamento = 'Teste do trigger B56' where id = $1",
      [erp],
    );
    await expect(
      consultar(emp.nomeBanco, "update vendas set observacao = 'depois' where id = $1", [erp]),
    ).rejects.toMatchObject(imutavel);
    const dc = (await detalhe(admin, erp)).body as VendaDetalhe;
    expect(
      (
        await amb
          .http()
          .put(`/api/vendas/${erp}/complementos`)
          .set(bearer(admin))
          .send({ ...complementos, versao: dc.versao })
      ).status,
    ).toBe(422);
    // O cancelamento pelo ERP (e a prévia) continuam recusando o rascunho.
    const rasc = await criarOk(admin, { lojaId: loja1 });
    expect((await amb.http().get(`/api/vendas/${rasc.id}/cancelamento`).set(bearer(admin))).status).toBe(404);
  });
});
