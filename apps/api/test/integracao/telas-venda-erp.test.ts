/**
 * As telas da venda do ERP (Fase 3, F3-B58; ERP 15.4; README da API › decisão 285), com a massa inventada:
 * - a exportação da listagem (`GET /vendas/exportacao`): só com `vendas.exportar` (ou `relatorios.exportar`) exporta,
 *   as mesmas vendas e a mesma ordem da tela, o Caixa "ERP" e o documento fiscal; sem `vendas.ver_lucro`, sem o custo e
 *   o lucro; a loja fora das permitidas recusada (403) e, sem loja, só as permitidas; a tarefa pedida pela rota (202) de
 *   quem perdeu `vendas.exportar`, ou `vendas.ver`, antes da execução falha sem gravar arquivo nem auditoria; a
 *   exportação na hora grava uma auditoria `exportar` com os filtros dela;
 * - o filtro "Documento fiscal: Sem documento" (ERP 15.4.1) na listagem e no arquivo;
 * - as opções do formulário (`GET /vendas/opcoes-erp`): só as formas que a venda do ERP aceita na loja (D246), os
 *   vendedores e as chaves em vigor, para o Vendedor (sem `formas_pagamento.ver`), e a recusa sem criar nem editar;
 * - a prévia (`POST /vendas/previa`): o cálculo da gravação sem gravar (nem venda, nem item, nem movimento de estoque,
 *   também a prazo), com o cadastro (lotes FEFO com o saldo, o saldo do estoque da loja; o combo com as opções que o
 *   cálculo aceita, a variação com o saldo dela, os complementos) e a recusa do cálculo como `erro` (com o item); o
 *   estoque da loja fora dos permitidos do usuário sai sem saldo (decisões 89/149).
 */
import { type PreviaVendaErp } from '@genesis/shared';
import ExcelJS from 'exceljs';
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
import { iniciarS3Falso, type S3Falso } from './s3-falso.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let s3: S3Falso | null = null;
let admin: string;
let loja1: string;
let loja2: string;
let estoque1: string;
let un: string;
let dinheiro: string;
let cerveja: string;
let generico: string;
let loteA: string;
let loteB: string;
let vendedorId: string;
let vendedor: string;
let vendedorExporta: string;
let soLoja1: string;
let soVer: string;
const vendasLoja1: string[] = [];
let vendaLoja2: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

async function inserir(sql: string, params: unknown[] = []): Promise<string> {
  const [r] = await consultar<{ id: string }>(emp.nomeBanco, `${sql} returning id`, params);
  return r!.id;
}

/** Uma venda do ERP finalizada na loja: `quantidade` cervejas a R$ 5,00 pagas em dinheiro. */
async function vendaFinalizada(lojaId: string, quantidade: number): Promise<string> {
  const v = await amb.http().post('/api/vendas').set(bearer(admin)).send({ lojaId });
  expect(v.status, JSON.stringify(v.body)).toBe(201);
  const r = await amb
    .http()
    .post(`/api/vendas/${v.body.id}/finalizar`)
    .set(bearer(admin))
    .send({
      versao: v.body.versao,
      itens: [{ produtoId: cerveja, quantidade: String(quantidade) }],
      pagamentos: [{ formaPagamentoId: dinheiro, valor: (quantidade * 5).toFixed(2), parcelas: 1 }],
    });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return v.body.id as string;
}

/** A entrada do saldo inicial no estoque da loja 1 (um acerto efetivado). */
async function entrada(item: Record<string, unknown>) {
  const a = await amb
    .http()
    .post('/api/acertos')
    .set(bearer(admin))
    .send({
      estoqueId: estoque1,
      tipoAjuste: 'entrada',
      dataContagem: horasAtras(6),
      motivo: 'Saldo inicial',
      itens: [item],
    });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  const e = await amb
    .http()
    .post(`/api/acertos/${a.body.id}/efetivar`)
    .set(bearer(admin))
    .send({ versao: a.body.versao });
  expect(e.status, JSON.stringify(e.body)).toBe(200);
}

/** Um produto inventado (as colunas extras pelo nome). */
const produto = (nome: string, preco: string, extras: Record<string, unknown> = {}) => {
  const colunas = ['nome', 'unidade_id', 'preco_venda', ...Object.keys(extras)];
  return inserir(
    `insert into produtos (${colunas.join(', ')}) values (${colunas.map((_, i) => `$${i + 1}`).join(', ')})`,
    [nome, un, preco, ...Object.values(extras)],
  );
};

/** O pedido de exportação: o arquivo (200) ou o JSON (a tarefa, o erro). */
async function exportar(query: Record<string, string>, token = admin) {
  const r = await amb
    .http()
    .get('/api/vendas/exportacao')
    .query(query)
    .set(bearer(token))
    .buffer(true)
    .parse((res, cb) => {
      const partes: Buffer[] = [];
      res.on('data', (p: Buffer) => partes.push(p));
      res.on('end', () => cb(null, Buffer.concat(partes)));
    });
  const corpo = r.body as Buffer;
  const json = r.status === 200 ? null : (JSON.parse(corpo.toString('utf8')) as Record<string, unknown>);
  return { status: r.status, corpo, json };
}

/** Cabeçalho e linhas da 1ª aba do `.xlsx`. */
async function lerXlsx(conteudo: Buffer) {
  const livro = new ExcelJS.Workbook();
  await livro.xlsx.load(conteudo as unknown as ArrayBuffer);
  const aba = livro.worksheets[0]!;
  const linhas: unknown[][] = [];
  aba.eachRow((r) => linhas.push((r.values as unknown[]).slice(1)));
  return { cabecalho: linhas[0] as string[], dados: linhas.slice(1) };
}

const coluna = (p: { cabecalho: string[]; dados: unknown[][] }, nome: string) => {
  const i = p.cabecalho.indexOf(nome);
  expect(i, `coluna ${nome}`).toBeGreaterThanOrEqual(0);
  return p.dados.map((l) => l[i]);
};

const codigos = async (ids: readonly string[]) =>
  (
    await consultar<{ numero_exibicao: string }>(
      emp.nomeBanco,
      'select numero_exibicao from vendas where id = any($1::uuid[]) order by numero_exibicao',
      [ids],
    )
  ).map((r) => r.numero_exibicao);

beforeAll(async () => {
  const s3Real = process.env.ARMAZENAMENTO_TESTE_URL;
  if (!s3Real) s3 = await iniciarS3Falso();
  amb = await criarAmbiente({
    env: {
      ARMAZENAMENTO_ENDPOINT: s3Real ?? s3!.url,
      ARMAZENAMENTO_BUCKET: `genesis-teste-telas-venda-${Date.now()}`,
    },
  });
  await amb.servicos.armazenamento.garantirBucket();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
  for (const l of [loja1, loja2])
    await consultar(emp.nomeBanco, 'insert into caixas (loja_id, numero, sistema) values ($1, 0, true)', [l]);
  [{ id: estoque1 }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'select estoque_id as id from lojas where id = $1',
    [loja1],
  )) as [{ id: string }];
  [{ id: un }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from unidades_medida where sigla = 'UN' and excluido_em is null",
  )) as [{ id: string }];
  [{ id: dinheiro }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where descricao = 'Dinheiro' and excluido_em is null",
  )) as [{ id: string }];
  cerveja = await inserir(
    "insert into produtos (nome, unidade_id, preco_venda, preco_custo) values ('CERVEJA TESTE B58', $1, '5.00', '3.00')",
    [un],
  );
  generico = await inserir(
    "insert into produtos (nome, unidade_id, preco_venda, generico) values ('DIVERSOS B58', $1, '0', true)",
    [un],
  );
  // Dois lotes da cerveja (o FEFO põe o que vence antes primeiro) e o saldo pela entrada no estoque da loja 1.
  loteB = await inserir(
    "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'B58-B', '2027-06-30')",
    [cerveja],
  );
  loteA = await inserir(
    "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'B58-A', '2027-01-31')",
    [cerveja],
  );
  for (const [loteId, quantidade] of [
    [loteA, '30'],
    [loteB, '20'],
  ] as const)
    await entrada({ produtoId: cerveja, quantidade, custoUnitario: '3.00', loteId });

  vendedorId = await criarUsuario(emp.nomeBanco, {
    login: 'vendedor_b58',
    perfil: 'vendedor',
    nome: 'Bia B58',
    lojas: [loja1],
  });
  await consultar(emp.nomeBanco, 'update usuarios set vendedor = true where id = $1', [vendedorId]);
  vendedor = await amb.entrar(emp.codigo, 'vendedor_b58', SENHA_TESTE);
  const idExporta = await criarUsuario(emp.nomeBanco, {
    login: 'vend_exporta_b58',
    perfil: 'vendedor',
    lojas: [loja1, loja2],
  });
  await consultar(
    emp.nomeBanco,
    "insert into usuarios_permissoes (usuario_id, permissao, efeito) values ($1, 'vendas.exportar', 'conceder')",
    [idExporta],
  );
  vendedorExporta = await amb.entrar(emp.codigo, 'vend_exporta_b58', SENHA_TESTE);
  await criarUsuario(emp.nomeBanco, {
    login: 'gerente_loja1_b58',
    perfil: 'gerente',
    lojas: [loja1],
  });
  soLoja1 = await amb.entrar(emp.codigo, 'gerente_loja1_b58', SENHA_TESTE);
  // Só ver as vendas (sem criar nem editar): o formulário não abre.
  const [perfilVer] = await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into perfis (nome, descricao, chave_sistema) values ('so_ver_b58', 'so_ver_b58', 'so_ver_b58') returning id",
  );
  await consultar(
    emp.nomeBanco,
    "insert into perfis_permissoes (perfil_id, permissao) values ($1, 'vendas.ver')",
    [perfilVer!.id],
  );
  await criarUsuario(emp.nomeBanco, { login: 'so_ver_b58', perfil: 'so_ver_b58' });
  soVer = await amb.entrar(emp.codigo, 'so_ver_b58', SENHA_TESTE);

  vendasLoja1.push(await vendaFinalizada(loja1, 2), await vendaFinalizada(loja1, 3));
  vendaLoja2 = await vendaFinalizada(loja2, 1);
}, 180_000);

afterAll(async () => {
  await amb?.fechar();
  await s3?.fechar();
});

describe('exportação da listagem (ERP 15.4.1)', () => {
  it('as vendas da tela, na mesma ordem, com o Caixa "ERP", o documento fiscal e o custo (vendas.ver_lucro)', async () => {
    const lista = await amb
      .http()
      .get('/api/vendas')
      .query({ treino: 'incluir', ordenar: 'codigo:asc' })
      .set(bearer(admin));
    expect(lista.status, JSON.stringify(lista.body)).toBe(200);
    const e = await exportar({ treino: 'incluir', ordenar: 'codigo:asc' });
    expect(e.status, e.corpo.toString('utf8')).toBe(200);
    const planilha = await lerXlsx(e.corpo);
    expect(planilha.cabecalho).toEqual([
      'Código',
      'Data/hora',
      'Dia operacional',
      'Cliente',
      'Tipo',
      'Situação',
      'Devolução',
      'Loja',
      'Caixa',
      'Operador',
      'Vendedor',
      'Total bruto',
      'Descontos',
      'Acréscimo',
      'Frete',
      'Total líquido',
      'Custo',
      'Lucro R$',
      'Baixa interna',
      'Documento fiscal',
    ]);
    // O rascunho fica fora, como na tela ("Todas" sem o rascunho, D249).
    expect(coluna(planilha, 'Código')).toEqual(
      (lista.body.itens as Array<{ numeroExibicao: string }>).map((v) => v.numeroExibicao),
    );
    expect(coluna(planilha, 'Código')).toEqual(await codigos([...vendasLoja1, vendaLoja2]));
    expect(new Set(coluna(planilha, 'Caixa'))).toEqual(new Set(['ERP']));
    expect(new Set(coluna(planilha, 'Documento fiscal'))).toEqual(new Set(['Sem documento']));
    expect(coluna(planilha, 'Total líquido')).toEqual([10, 15, 5]);
    expect(coluna(planilha, 'Custo')).toEqual([6, 9, 3]);
    expect(coluna(planilha, 'Lucro R$')).toEqual([4, 6, 2]);
  });

  it('o Vendedor sem vendas.exportar não exporta (403); com ela exporta, sem o custo e o lucro', async () => {
    const sem = await exportar({ treino: 'incluir' }, vendedor);
    expect(sem.status).toBe(403);
    expect(sem.json!.codigo).toBe('SEM_PERMISSAO');
    const com = await exportar({ treino: 'incluir', formato: 'csv' }, vendedorExporta);
    expect(com.status, com.corpo.toString('utf8')).toBe(200);
    const texto = com.corpo.toString('utf8');
    const cabecalho = texto.replace(/^\uFEFF/, '').split('\r\n')[0]!;
    expect(cabecalho).toContain('Total líquido');
    expect(cabecalho).not.toContain('Custo');
    expect(cabecalho).not.toContain('Lucro');
  });

  it('a loja fora das permitidas é recusada (403); sem loja, só as vendas das permitidas', async () => {
    const fora = await exportar({ lojaId: loja2 }, soLoja1);
    expect(fora.status).toBe(403);
    const todas = await exportar({ treino: 'incluir' }, soLoja1);
    expect(todas.status, todas.corpo.toString('utf8')).toBe(200);
    expect(coluna(await lerXlsx(todas.corpo), 'Código')).toEqual(
      (await codigos(vendasLoja1)).slice().sort().reverse(),
    );
  });

  /**
   * O pedido pela rota acima do limite da hora (202, a tarefa na fila sem o trabalhador neste ambiente), a permissão
   * mexida antes da execução e a execução: falha sem gravar arquivo nem auditoria.
   */
  async function pedirTarefaEPerder(login: string, perder: string) {
    const id = await criarUsuario(emp.nomeBanco, { login, perfil: 'vendedor', lojas: [loja1] });
    await consultar(
      emp.nomeBanco,
      "insert into usuarios_permissoes (usuario_id, permissao, efeito) values ($1, 'vendas.exportar', 'conceder')",
      [id],
    );
    const token = await amb.entrar(emp.codigo, login, SENHA_TESTE);
    const opcoes = amb.servicos.exportacoes.opcoes;
    const limite = opcoes.limiteNaHora;
    opcoes.limiteNaHora = 0;
    let tarefaId: string;
    try {
      // No pedido, tem `vendas.exportar` e `vendas.ver`: a tarefa nasce (202).
      const pedido = await exportar({ treino: 'incluir' }, token);
      expect(pedido.status, pedido.corpo.toString('utf8')).toBe(202);
      tarefaId = pedido.json!.tarefaId as string;
    } finally {
      opcoes.limiteNaHora = limite;
    }
    // Antes da execução, perde a permissão (a concessão sai, ou a do perfil é negada).
    if (perder === 'vendas.exportar')
      await consultar(
        emp.nomeBanco,
        "delete from usuarios_permissoes where usuario_id = $1 and permissao = 'vendas.exportar'",
        [id],
      );
    else
      await consultar(
        emp.nomeBanco,
        "insert into usuarios_permissoes (usuario_id, permissao, efeito) values ($1, $2, 'negar')",
        [id, perder],
      );
    const contagens = async () =>
      (
        await consultar<{ arquivos: string; auditoria: string }>(
          emp.nomeBanco,
          `select (select count(*) from arquivos)::text as arquivos,
                  (select count(*) from auditoria where acao = 'exportar')::text as auditoria`,
        )
      )[0];
    const antes = await contagens();
    await amb.servicos.tarefas.executar(emp.empresaId, tarefaId);
    const [fim] = await consultar<{ status: string; erro: string; arquivo_id: string | null }>(
      emp.nomeBanco,
      'select status, erro, arquivo_id from tarefas where id = $1',
      [tarefaId],
    );
    expect(await contagens()).toEqual(antes);
    return fim;
  }

  it('vendas.exportar tirada entre o pedido (202) e a execução: a tarefa falha sem arquivo nem auditoria', async () => {
    expect(await pedirTarefaEPerder('revogado_b58', 'vendas.exportar')).toEqual({
      status: 'falhou',
      erro: 'Você não tem permissão para exportar.',
      arquivo_id: null,
    });
  });

  it('vendas.ver tirada entre o pedido e a execução (com vendas.exportar mantida): a tarefa falha também', async () => {
    expect(await pedirTarefaEPerder('sem_ver_b58', 'vendas.ver')).toEqual({
      status: 'falhou',
      erro: 'Você não tem permissão para exportar.',
      arquivo_id: null,
    });
  });

  it('a exportação na hora grava uma auditoria exportar (Vendas › Exportar) com os filtros dela', async () => {
    const contar = async () =>
      Number(
        (
          await consultar<{ n: string }>(
            emp.nomeBanco,
            "select count(*)::text as n from auditoria where acao = 'exportar'",
          )
        )[0]!.n,
      );
    const antes = await contar();
    const e = await exportar({ lojaId: loja2 });
    expect(e.status).toBe(200);
    expect(await contar()).toBe(antes + 1);
    const [a] = await consultar<{ entidade: string; localizacao: string; loja: string | null }>(
      emp.nomeBanco,
      `select entidade, localizacao, depois->'filtros'->>'lojaId' as loja from auditoria
        where acao = 'exportar' order by criado_em desc limit 1`,
    );
    expect(a).toEqual({ entidade: 'vendas', localizacao: 'Vendas › Exportar', loja: loja2 });
  });
});

describe('filtro "Documento fiscal: Sem documento" (ERP 15.4.1)', () => {
  it('tira a venda com documento (autorizada) da listagem e do arquivo', async () => {
    const comNota = vendasLoja1[0]!;
    await consultar(emp.nomeBanco, "update vendas set status_fiscal = 'autorizada' where id = $1", [comNota]);
    try {
      const todas = await amb.http().get('/api/vendas').query({ lojaId: loja1 }).set(bearer(admin));
      expect(todas.body.total).toBe(2);
      const sem = await amb
        .http()
        .get('/api/vendas')
        .query({ lojaId: loja1, documentoFiscal: 'sem_documento' })
        .set(bearer(admin));
      expect(sem.status, JSON.stringify(sem.body)).toBe(200);
      expect((sem.body.itens as Array<{ id: string }>).map((v) => v.id)).toEqual([vendasLoja1[1]]);
      const e = await exportar({ lojaId: loja1, documentoFiscal: 'sem_documento' });
      expect(coluna(await lerXlsx(e.corpo), 'Código')).toEqual(await codigos([vendasLoja1[1]!]));
      const invalido = await amb
        .http()
        .get('/api/vendas')
        .query({ documentoFiscal: 'autorizada' })
        .set(bearer(admin));
      expect(invalido.status).toBe(422);
    } finally {
      await consultar(emp.nomeBanco, "update vendas set status_fiscal = 'nao_aplicavel' where id = $1", [
        comNota,
      ]);
    }
  });
});

describe('opções do formulário (GET /vendas/opcoes-erp)', () => {
  it('o Vendedor lê só as formas que a venda do ERP aceita, os vendedores e as chaves da loja', async () => {
    const r = await amb.http().get('/api/vendas/opcoes-erp').query({ lojaId: loja1 }).set(bearer(vendedor));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const tipos = (r.body.formas as Array<{ tipoForma: string; descricao: string }>).map((f) => f.tipoForma);
    expect(tipos).toContain('dinheiro');
    expect(tipos).not.toContain('vale');
    expect(tipos).not.toContain('consumo_interno');
    expect(r.body.vendedores).toContainEqual(expect.objectContaining({ id: vendedorId, nome: 'Bia B58' }));
    expect(r.body.configuracoes).toEqual({
      geraDatasParcelamento: true,
      exigeTipoFrete: false,
      forcaEscolhaVendedor: false,
      validaEstoque: false,
      permiteProdutosIguais: true,
    });
  });

  it('sem criar nem editar a venda, 403; a loja fora das permitidas, 403', async () => {
    const r = await amb.http().get('/api/vendas/opcoes-erp').query({ lojaId: loja1 }).set(bearer(soVer));
    expect(r.status).toBe(403);
    const fora = await amb.http().get('/api/vendas/opcoes-erp').query({ lojaId: loja2 }).set(bearer(soLoja1));
    expect(fora.status).toBe(403);
  });
});

describe('prévia do formulário (POST /vendas/previa)', () => {
  it('o preço e o bruto da gravação, os lotes em FEFO com o saldo e o saldo da loja, sem gravar nada', async () => {
    const [antes] = await consultar<{ n: string }>(emp.nomeBanco, 'select count(*)::text as n from vendas');
    const r = await amb
      .http()
      .post('/api/vendas/previa')
      .set(bearer(vendedor))
      .send({ lojaId: loja1, itens: [{ produtoId: cerveja, quantidade: '4' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = r.body as PreviaVendaErp;
    expect(p.erro).toBeNull();
    expect(p.itens![0]!.linhas).toEqual([
      expect.objectContaining({
        produtoId: cerveja,
        quantidade: '4.000',
        precoUnitario: '5.0000',
        valorBruto: '20.00',
      }),
    ]);
    const cadastro = p.produtos.find((x) => x.id === cerveja)!;
    expect(cadastro.lotes.map((l) => [l.lote, Number(l.saldo)])).toEqual([
      ['B58-A', 30 - 5],
      ['B58-B', 20],
    ]);
    // Nenhum dos dois venceu (decisão 288): a tela oferece os dois.
    expect(cadastro.lotes.map((l) => l.vencido)).toEqual([false, false]);
    expect(cadastro.saldos.map((s) => Number(s.quantidade))).toEqual([45]);
    const [depois] = await consultar<{ n: string }>(emp.nomeBanco, 'select count(*)::text as n from vendas');
    expect(depois).toEqual(antes);
  });

  it('a recusa do cálculo volta em erro, com o item, e o cadastro mesmo assim', async () => {
    const r = await amb
      .http()
      .post('/api/vendas/previa')
      .set(bearer(vendedor))
      .send({
        lojaId: loja1,
        itens: [
          { produtoId: cerveja, quantidade: '1' },
          { produtoId: generico, quantidade: '1' },
        ],
      });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = r.body as PreviaVendaErp;
    expect(p.itens).toBeNull();
    expect(p.erro!.item).toBe(2);
    expect(p.produtos.find((x) => x.id === generico)!.pedePreco).toBe(true);
  });

  it('o aviso do limite de crédito antes do Finalizar (F4-B24): a prazo acima do disponível do cliente; abaixo, nada', async () => {
    const [{ id: caderneta }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from formas_pagamento where descricao = 'Caderneta' and excluido_em is null",
    )) as [{ id: string }];
    const cliente = await inserir(
      "insert into pessoas (nome, tipo, limite_compras) values ('Cliente B58', 'PF', 10)",
    );
    const previa = (valor: string) =>
      amb
        .http()
        .post('/api/vendas/previa')
        .set(bearer(vendedor))
        .send({
          lojaId: loja1,
          clienteId: cliente,
          itens: [{ produtoId: cerveja, quantidade: String(Number(valor) / 5) }],
          pagamentos: [{ formaPagamentoId: caderneta, valor, parcelas: 1 }],
        });
    const acima = await previa('20.00');
    expect(acima.status, JSON.stringify(acima.body)).toBe(200);
    expect((acima.body as PreviaVendaErp).avisos).toEqual([
      { codigo: 'limite_credito', mensagem: expect.stringContaining('A venda não finaliza assim') },
    ]);
    // F4-B24: a prévia traz o crédito do cliente (o vendedor não tem `pessoas.editar_credito` nem
    // `contas_receber.ver`: sem o saldo em aberto, D306).
    expect((acima.body as PreviaVendaErp).credito).toMatchObject({
      limite: '10.00',
      saldoAberto: null,
      disponivel: '10.00',
      aPrazo: '20.00',
      motivo: 'limite',
    });
    const abaixo = await previa('10.00');
    expect((abaixo.body as PreviaVendaErp).avisos).toEqual([]);
  });

  it('sem criar nem editar a venda, 403', async () => {
    const r = await amb
      .http()
      .post('/api/vendas/previa')
      .set(bearer(soVer))
      .send({ lojaId: loja1, itens: [] });
    expect(r.status).toBe(403);
  });

  it('a prévia a prazo não grava nada: nem venda, nem item, nem pagamento, nem movimento de estoque', async () => {
    const [{ id: caderneta }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from formas_pagamento where descricao = 'Caderneta' and excluido_em is null",
    )) as [{ id: string }];
    const cliente = await inserir("insert into pessoas (nome, tipo) values ('Cliente prazo B58', 'PF')");
    const contagens = async () =>
      (
        await consultar<Record<string, string>>(
          emp.nomeBanco,
          `select (select count(*) from vendas)::text as vendas,
                  (select count(*) from itens_venda)::text as itens,
                  (select count(*) from pagamentos_venda)::text as pagamentos,
                  (select count(*) from parcelas_venda)::text as parcelas,
                  (select count(*) from movimentos_estoque)::text as movimentos`,
        )
      )[0];
    const antes = await contagens();
    const r = await amb
      .http()
      .post('/api/vendas/previa')
      .set(bearer(vendedor))
      .send({
        lojaId: loja1,
        clienteId: cliente,
        itens: [{ produtoId: cerveja, quantidade: '2' }],
        pagamentos: [
          {
            formaPagamentoId: caderneta,
            valor: '10.00',
            parcelas: 2,
            vencimentos: [
              { vencimento: '2027-02-10', valor: '5.00' },
              { vencimento: '2027-03-10', valor: '5.00' },
            ],
          },
        ],
      });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as PreviaVendaErp).erro).toBeNull();
    expect(await contagens()).toEqual(antes);
  });

  it('o combo com as opções que o cálculo aceita, a variação com o saldo dela e os complementos; a escolha devolvida calcula', async () => {
    const refri = await produto('REFRI B58', '4.00');
    const sucoInativo = await produto('SUCO INATIVO B58', '4.00', { ativo: false });
    const outroCombo = await produto('OUTRO COMBO B58', '9.00', { tipo: 'kit' });
    const combo = await produto('COMBO B58', '20.00', { tipo: 'kit' });
    const posicao = await inserir(
      `insert into produtos_componentes (produto_id, tipo, componente_id, quantidade, rotulo_posicao, permite_substituicao, ordem)
       values ($1, 'kit', $2, 2, 'Bebida', true, 1)`,
      [combo, cerveja],
    );
    const alternativa = await inserir(
      `insert into produtos_componentes_alternativas (componente_id, produto_id, acrescimo, ordem) values ($1, $2, 1.00, 1)`,
      [posicao, refri],
    );
    // A inativa e o combo dentro do combo ficam fora das opções (10.9.1), como no cálculo.
    for (const [alt, ordem] of [
      [sucoInativo, 2],
      [outroCombo, 3],
    ] as const)
      await consultar(
        emp.nomeBanco,
        'insert into produtos_componentes_alternativas (componente_id, produto_id, acrescimo, ordem) values ($1, $2, 0, $3)',
        [posicao, alt, ordem],
      );
    const vinho = await produto('VINHO B58', '30.00', { tipo: 'com_variacoes' });
    const tinto = await inserir("insert into produtos_variacoes (produto_id, nome) values ($1, 'TINTO')", [
      vinho,
    ]);
    await entrada({ produtoId: vinho, variacaoId: tinto, quantidade: '7', custoUnitario: '12.00' });
    const lanche = await produto('LANCHE B58', '15.00', { tipo: 'com_complementos' });
    const grupo = await inserir(
      "insert into produtos_grupos_complementos (produto_id, nome, minimo, maximo) values ($1, 'Molhos', 0, 2)",
      [lanche],
    );
    const barbecue = await inserir(
      "insert into produtos_complementos (grupo_id, descricao, preco_adicional, ordem) values ($1, 'Barbecue', 1.50, 1)",
      [grupo],
    );
    const previa = (escolha: Record<string, unknown>[]) =>
      amb
        .http()
        .post('/api/vendas/previa')
        .set(bearer(vendedor))
        .send({
          lojaId: loja1,
          itens: [
            { produtoId: combo, quantidade: '1', combo: escolha },
            { produtoId: vinho, variacaoId: tinto, quantidade: '1' },
            { produtoId: lanche, quantidade: '1', complementos: [barbecue] },
          ],
        });
    const r = await previa([]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = r.body as PreviaVendaErp;
    const cadCombo = p.produtos.find((x) => x.id === combo)!;
    expect(cadCombo.saldos).toEqual([]);
    expect(cadCombo.combo).toHaveLength(1);
    const pos = cadCombo.combo[0]!;
    expect(pos).toMatchObject({ componenteId: posicao, rotulo: 'Bebida' });
    expect(pos.opcoes.map((o) => [o.alternativaId, o.produtoId, Number(o.acrescimo)])).toEqual([
      [null, cerveja, 0],
      [alternativa, refri, 1],
    ]);
    const cadVinho = p.produtos.find((x) => x.id === vinho)!;
    expect(cadVinho.variacoes).toEqual([{ id: tinto, nome: 'TINTO' }]);
    expect(cadVinho.saldos.map((x) => [x.variacaoId, Number(x.quantidade)])).toEqual([[tinto, 7]]);
    const cadLanche = p.produtos.find((x) => x.id === lanche)!;
    expect(cadLanche.complementos).toEqual([
      expect.objectContaining({
        nome: 'Molhos',
        opcoes: [expect.objectContaining({ id: barbecue, descricao: 'Barbecue' })],
      }),
    ]);
    // Cada opção que a prévia oferece, mandada de volta como a escolha da tela, calcula sem erro.
    for (const opcao of pos.opcoes) {
      const escolhida = await previa([
        { componenteId: pos.componenteId, alternativaId: opcao.alternativaId },
      ]);
      expect(escolhida.status, JSON.stringify(escolhida.body)).toBe(200);
      const q = escolhida.body as PreviaVendaErp;
      expect(q.erro, JSON.stringify(q.erro)).toBeNull();
      expect(q.itens![0]!.linhas.map((l) => l.produtoId)).toEqual([opcao.produtoId]);
    }
    // A alternativa que a prévia não oferece (a inativa) o cálculo recusa, com o item.
    const [inativa] = await consultar<{ id: string }>(
      emp.nomeBanco,
      'select id from produtos_componentes_alternativas where produto_id = $1',
      [sucoInativo],
    );
    const recusada = await previa([{ componenteId: pos.componenteId, alternativaId: inativa!.id }]);
    expect((recusada.body as PreviaVendaErp).erro).toMatchObject({ item: 1 });
  });

  it('o estoque da loja fora dos estoques permitidos do usuário: sem o saldo (nem o do lote), com os lotes para a escolha', async () => {
    await criarUsuario(emp.nomeBanco, {
      login: 'sem_estoque_b58',
      perfil: 'vendedor',
      lojas: [loja1],
      estoques: [],
    });
    const token = await amb.entrar(emp.codigo, 'sem_estoque_b58', SENHA_TESTE);
    const saldos = await amb.http().get(`/api/produtos/${cerveja}/saldos`).set(bearer(token));
    expect(saldos.status, JSON.stringify(saldos.body)).toBe(200);
    expect(JSON.stringify(saldos.body)).not.toContain(estoque1);
    const r = await amb
      .http()
      .post('/api/vendas/previa')
      .set(bearer(token))
      .send({ lojaId: loja1, itens: [{ produtoId: cerveja, quantidade: '1' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const cadastro = (r.body as PreviaVendaErp).produtos.find((x) => x.id === cerveja)!;
    expect(cadastro.saldos).toEqual([]);
    expect(cadastro.lotes.map((l) => [l.lote, l.saldo])).toEqual([
      ['B58-A', null],
      ['B58-B', null],
    ]);
  });
});

describe('recibo não fiscal no Imprimir (vendas.usa_recibo)', () => {
  it('o padrão do recibo_venda diz se está em uso na loja; os outros tipos, sempre', async () => {
    const padrao = (tipo: string) =>
      amb.http().get(`/api/templates-documentos/padrao?tipo=${tipo}&lojaId=${loja1}`).set(bearer(vendedor));
    const ligado = await padrao('recibo_venda');
    expect(ligado.status, JSON.stringify(ligado.body)).toBe(200);
    expect(ligado.body.emUso).toBe(true);
    const cfg = (v: boolean) =>
      amb
        .http()
        .put('/api/configuracoes')
        .set(bearer(admin))
        .send({ lojaId: null, valores: { 'vendas.usa_recibo': v } });
    expect((await cfg(false)).status).toBe(200);
    try {
      expect((await padrao('recibo_venda')).body.emUso).toBe(false);
      expect((await padrao('impressao_venda')).body.emUso).toBe(true);
    } finally {
      await cfg(true);
    }
  });
});
