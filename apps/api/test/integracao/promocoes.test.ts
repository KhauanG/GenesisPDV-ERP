/**
 * Promoções no ERP (Fase 3, F3-B34; ERP 8.8; MD 3.6.11; README da API › decisão 262): o CRUD com versão (409) e
 * auditoria legível, as permissões e as lojas do usuário, a trava de preço (`geral.altera_preco_produto_erp`), a trava
 * dura da chave dos caixas, a promoção vigente do produto e a descida ao caixa pelo fluxo `catalogo`.
 */
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  CODIGO_TERMINAIS_DESATUALIZADOS,
  VERSAO_PDV_R4,
  type Ativar,
  type PromocaoDetalhe,
  type PromocaoDoProduto,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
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

const ATIVAR = JSON.parse(
  readFileSync(
    new URL('../../../../packages/shared/testes/sync/ativar.requisicao.json', import.meta.url),
    'utf8',
  ),
) as Ativar;

let amb: Ambiente;
let emp: EmpresaTeste;
let loja1: string;
let loja2: string;
const token = { admin: '', gerente: '', estoquista: '', financeiro: '' };
const cat = { bebidas: '', cerveja: '', vinho: '' };
const prod = { lata: '', vinho: '', kit: '' };
let pix: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function um(sqlTexto: string, valores: unknown[] = []): Promise<string> {
  const [l] = await consultar<{ id: string }>(emp.nomeBanco, sqlTexto, valores);
  return l!.id;
}

async function categoria(nome: string, pai?: { id: string; nome: string }): Promise<string> {
  const id = uuidv7();
  await consultar(
    emp.nomeBanco,
    `insert into categorias (id, nome, categoria_pai_id, caminho, caminho_nomes, nivel) values ($1, $2, $3, $4, $5, $6)`,
    [
      id,
      nome,
      pai?.id ?? null,
      pai ? `${pai.id}/${id}` : id,
      pai ? `${pai.nome} > ${nome}` : nome,
      pai ? 2 : 1,
    ],
  );
  return id;
}

async function produto(nome: string, categoriaId: string | null, tipo = 'simples'): Promise<string> {
  const id = await um(
    `insert into produtos (nome, tipo, unidade_id, preco_venda)
     values ($1, $2, (select id from unidades_medida where sigla = 'UN'), '5.00') returning id`,
    [nome, tipo],
  );
  if (categoriaId)
    await consultar(
      emp.nomeBanco,
      'insert into produtos_categorias (produto_id, categoria_id) values ($1, $2)',
      [id, categoriaId],
    );
  return id;
}

const corpo = (extra: Record<string, unknown> = {}) => ({
  nome: 'LEVE 3 PAGUE 2',
  tipo: 'leve_pague',
  parametros: { leve: 3, pague: 2 },
  itens: [{ produtoId: prod.lata }],
  ...extra,
});
const post = (t: string, c: unknown) =>
  amb
    .http()
    .post('/api/promocoes')
    .set(bearer(t))
    .send(c as object);
const put = (t: string, id: string, c: unknown) =>
  amb
    .http()
    .put(`/api/promocoes/${id}`)
    .set(bearer(t))
    .send(c as object);
const get = (t: string, caminho: string) => amb.http().get(`/api/promocoes${caminho}`).set(bearer(t));
const del = (t: string, id: string) => amb.http().delete(`/api/promocoes/${id}`).set(bearer(t));

async function criar(extra: Record<string, unknown> = {}, t = token.admin): Promise<PromocaoDetalhe> {
  const r = await post(t, corpo(extra));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as PromocaoDetalhe;
}

/** O detalhe de volta como corpo do PUT, com o que muda. */
const deVolta = (d: PromocaoDetalhe, extra: Record<string, unknown> = {}) => ({
  ...d,
  lojas: d.lojas?.map((l) => l.id) ?? null,
  itens: d.itens.map(({ produtoId, categoriaId }) => ({ produtoId, categoriaId })),
  ...extra,
});

const configurar = (valores: Record<string, unknown>, lojaId: string | null = null) =>
  amb.http().put('/api/configuracoes').set(bearer(token.admin)).send({ lojaId, valores });

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja Bairro');
  token.admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  for (const perfil of ['gerente', 'estoquista', 'financeiro'] as const) {
    await criarUsuario(emp.nomeBanco, { login: `${perfil}_b34`, perfil, lojas: [loja1] });
    token[perfil] = await amb.entrar(emp.codigo, `${perfil}_b34`, SENHA_TESTE);
  }
  cat.bebidas = await categoria('BEBIDAS B34');
  cat.cerveja = await categoria('CERVEJA B34', { id: cat.bebidas, nome: 'BEBIDAS B34' });
  cat.vinho = await categoria('VINHO B34');
  prod.lata = await produto('CERV B34 LT 350ML', cat.cerveja);
  prod.vinho = await produto('VINHO B34 750ML', cat.vinho);
  prod.kit = await produto('COMBO B34', cat.cerveja, 'kit');
  pix = await um(
    "select id from formas_pagamento where excluido_em is null and ativa and usa_pdv and descricao ilike '%pix%' order by ordem limit 1",
  );
});

afterAll(async () => {
  await amb?.fechar();
});

describe('CRUD /promocoes', () => {
  it('cria, lê, lista, altera casando os itens e exclui logicamente', async () => {
    const d = await criar({
      nome: 'Happy hour',
      diasSemana: [6, 5],
      horaInicio: '17:00',
      horaFim: '19:00',
      lojas: [loja1],
      itens: [{ produtoId: prod.lata }, { categoriaId: cat.vinho }],
    });
    expect(d).toMatchObject({
      resumo: 'Leve 3, pague 2',
      situacao: 'vigente',
      diasSemana: [5, 6],
      horaInicio: '17:00',
      horaFim: '19:00',
      lojas: [{ id: loja1, nome: 'Loja Centro' }],
      outrasLojas: 0,
      parametros: { leve: 3, pague: 2 },
    });
    expect(d.itens.map((i) => i.nome)).toEqual([expect.stringMatching(/^\d+ - CERV B34/), 'VINHO B34']);

    const antes = await consultar<{ id: string; produto_id: string | null }>(
      emp.nomeBanco,
      'select id, produto_id from promocoes_itens where promocao_id = $1',
      [d.id],
    );
    const r = await put(
      token.admin,
      d.id,
      deVolta(d, {
        tipo: 'desconto_pct_item',
        parametros: { pct: '10' },
        itens: [{ produtoId: prod.lata }, { produtoId: prod.vinho }],
      }),
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ resumo: '10%', parametros: { pct: '10.0000' } });
    expect(r.body.versao).toBeGreaterThan(d.versao);
    const depois = await consultar<{ id: string; produto_id: string | null; excluido: boolean }>(
      emp.nomeBanco,
      'select id, produto_id, excluido_em is not null as excluido from promocoes_itens where promocao_id = $1',
      [d.id],
    );
    // O item que ficou mantém o id; o que saiu é excluído logicamente.
    expect(depois).toHaveLength(3);
    const daLata = antes.find((i) => i.produto_id === prod.lata)!;
    expect(depois).toContainEqual({ ...daLata, excluido: false });
    expect(depois.find((i) => i.produto_id === null)?.excluido).toBe(true);

    // A versão antiga é recusada, inclusive quando só um item mudou por fora.
    const velha = await put(token.admin, d.id, deVolta(d));
    expect(velha.status).toBe(409);
    expect(velha.body.codigo).toBe('CONFLITO_VERSAO');

    expect((await del(token.admin, d.id)).status).toBe(204);
    expect((await get(token.admin, `/${d.id}`)).status).toBe(404);
    const [vivos] = await consultar<{ n: number }>(
      emp.nomeBanco,
      'select count(*)::int as n from promocoes_itens where promocao_id = $1 and excluido_em is null',
      [d.id],
    );
    expect(vivos!.n).toBe(0);
  });

  it('a listagem filtra por nome, tipo, situação e loja', async () => {
    await criar({ nome: 'FILTRO vigente' });
    await criar({ nome: 'FILTRO futura', inicio: '2099-01-01T00:00:00Z', lojas: [loja2] });
    await criar({ nome: 'FILTRO encerrada', fim: '2020-01-01T00:00:00Z' });
    await criar({ nome: 'FILTRO inativa', ativo: false, tipo: 'preco_fixo', parametros: { preco: '4,49' } });
    const nomes = async (q: string) =>
      ((await get(token.admin, `?nome=filtro${q}`)).body.itens as Array<{ nome: string }>).map((i) =>
        i.nome.replace('FILTRO ', ''),
      );
    expect(await nomes('')).toEqual(['encerrada', 'futura', 'inativa', 'vigente']);
    expect(await nomes('&situacao=vigentes')).toEqual(['vigente']);
    expect(await nomes('&situacao=futuras')).toEqual(['futura']);
    expect(await nomes('&situacao=encerradas')).toEqual(['encerrada']);
    expect(await nomes('&situacao=inativas')).toEqual(['inativa']);
    expect(await nomes('&tipo=preco_fixo')).toEqual(['inativa']);
    expect(await nomes(`&lojaId=${loja1}`)).toEqual(['encerrada', 'inativa', 'vigente']);
    expect((await get(token.gerente, `?lojaId=${loja2}`)).status).toBe(403);
  });

  it('confere as referências no campo: produto, categoria, forma, loja e os tipos que não entram', async () => {
    const campos = async (extra: Record<string, unknown>) => {
      const r = await post(token.admin, corpo(extra));
      expect(r.status, JSON.stringify(r.body)).toBe(422);
      return Object.keys(r.body.campos ?? {});
    };
    expect(await campos({ itens: [{ produtoId: uuidv7() }, { categoriaId: uuidv7() }] })).toEqual([
      'itens.0.produtoId',
      'itens.1.categoriaId',
    ]);
    expect(await campos({ itens: [{ produtoId: prod.kit }] })).toEqual(['itens.0.produtoId']);
    expect(await campos({ lojas: [uuidv7()] })).toEqual(['lojas']);
    expect(
      await campos({
        tipo: 'forma_pagamento',
        parametros: { forma_pagamento_id: uuidv7(), pct: '5' },
        itens: [],
      }),
    ).toEqual(['parametros.forma_pagamento_id']);
    expect(await campos({ tipo: 'combo', parametros: { preco: '10' } })).toEqual(['tipo']);
  });

  it('o produto excluído depois não impede de inativar a promoção', async () => {
    const some = await produto('SOME B34', null);
    const d = await criar({ nome: 'COM EXCLUIDO', itens: [{ produtoId: some }] });
    await consultar(emp.nomeBanco, 'update produtos set excluido_em = now() where id = $1', [some]);
    const lido = (await get(token.admin, `/${d.id}`)).body as PromocaoDetalhe;
    expect(lido.itens[0]).toMatchObject({ excluido: true, nome: expect.stringContaining('SOME B34') });
    const r = await put(token.admin, d.id, deVolta(lido, { ativo: false }));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });

  it('as opções trazem a forma gravada que saiu do caixa ou foi excluída, marcada; sem promoção viva, não', async () => {
    const forma = await um(
      "insert into formas_pagamento (descricao, tipo_forma, meio_pagamento_fiscal) values ('VALE B34', 'outros', '99') returning id",
    );
    const naLista = async () =>
      (await get(token.admin, '/opcoes')).body.formas.find((f: { id: string }) => f.id === forma);
    const d = await criar({
      nome: 'FORMA FORA DO CAIXA',
      tipo: 'forma_pagamento',
      parametros: { forma_pagamento_id: forma, pct: 5 },
      itens: [],
    });
    const base = { id: forma, descricao: 'VALE B34', ativa: true };
    expect(await naLista()).toEqual({ ...base, noCaixa: true });
    await consultar(emp.nomeBanco, 'update formas_pagamento set usa_pdv = false where id = $1', [forma]);
    expect(await naLista()).toEqual({ ...base, noCaixa: false });
    await consultar(
      emp.nomeBanco,
      'update formas_pagamento set usa_pdv = true, excluido_em = now() where id = $1',
      [forma],
    );
    expect(await naLista()).toEqual({ ...base, noCaixa: false });
    expect((await del(token.admin, d.id)).status).toBeLessThan(300);
    expect(await naLista()).toBeUndefined();
  });

  it('auditoria: os nomes no lugar dos ids e o que mudou em texto, sem o nome das lojas', async () => {
    const d = await criar({ nome: 'AUDITADA', tipo: 'desconto_pct_item', parametros: { pct: '10' } });
    await put(
      token.admin,
      d.id,
      deVolta(d, {
        parametros: { pct: '15' },
        lojas: [loja2],
        itens: [{ produtoId: prod.lata }, { categoriaId: cat.bebidas }],
      }),
    );
    await del(token.admin, d.id);
    const linhas = await consultar<{
      acao: string;
      descricao: string;
      depois: Record<string, unknown> | null;
    }>(
      emp.nomeBanco,
      "select acao, descricao, depois from auditoria where entidade = 'promocoes' and registro_id = $1 order by ocorrido_em, id",
      [d.id],
    );
    expect(linhas.map((l) => l.acao)).toEqual(['criar', 'editar', 'excluir']);
    expect(linhas[0]!.descricao).toBe('Desconto % no item: 10%');
    expect(linhas[1]!.descricao).toBe(
      'Regra: 10% → 15%; Itens incluídos: Categoria BEBIDAS B34; Lojas alteradas',
    );
    expect(linhas[1]!.depois).toMatchObject({
      tipo: 'Desconto % no item',
      lojas: [{ lojaId: loja2, nome: 'Loja Bairro' }],
    });
  });
});

describe('permissões e lojas', () => {
  it('sem promocoes.ver é 403; o Estoquista cria e edita, mas não exclui', async () => {
    expect((await get(token.financeiro, '')).status).toBe(403);
    expect((await post(token.financeiro, corpo())).status).toBe(403);
    const d = await criar({ nome: 'DO ESTOQUISTA', lojas: [loja1] }, token.estoquista);
    expect((await put(token.estoquista, d.id, deVolta(d, { prioridade: 2 }))).status).toBe(200);
    expect((await del(token.estoquista, d.id)).status).toBe(403);
  });

  it('loja não permitida: não cria nem inclui; a promoção de outra loja não aparece; a mista é só consulta', async () => {
    expect((await post(token.gerente, corpo({ lojas: [loja2] }))).status).toBe(403);
    const minha = await criar({ nome: 'MINHA', lojas: [loja1] }, token.gerente);
    expect((await put(token.gerente, minha.id, deVolta(minha, { lojas: [loja1, loja2] }))).status).toBe(403);

    const outra = await criar({ nome: 'DE OUTRA', lojas: [loja2] });
    expect((await get(token.gerente, `/${outra.id}`)).status).toBe(404);
    expect((await get(token.gerente, '?nome=de outra')).body.total).toBe(0);
    expect((await put(token.gerente, outra.id, deVolta(outra))).status).toBe(403);

    const mista = await criar({ nome: 'MISTA', lojas: [loja1, loja2] });
    const vista = (await get(token.gerente, `/${mista.id}`)).body as PromocaoDetalhe;
    expect(vista).toMatchObject({ lojas: [{ id: loja1 }], outrasLojas: 1 });
    expect(JSON.stringify(vista)).not.toContain('Loja Bairro');
    // Gravar de volta só com a loja visível tiraria a outra sem ninguém ver: recusado, como o excluir.
    expect((await put(token.gerente, mista.id, deVolta(vista))).status).toBe(403);
    expect((await del(token.gerente, mista.id)).status).toBe(403);
  });
});

describe('trava de preço (geral.altera_preco_produto_erp = Não)', () => {
  it('sem produtos.alterar_preco não cria nem edita, em nenhum tipo; com a permissão, grava', async () => {
    const d = await criar({ nome: 'TRAVADA', lojas: [loja1] }, token.estoquista);
    expect((await get(token.estoquista, '/opcoes')).body.alteraPreco).toBe(true);
    expect((await configurar({ 'geral.altera_preco_produto_erp': false })).status).toBe(200);
    try {
      expect((await get(token.estoquista, '/opcoes')).body.alteraPreco).toBe(false);
      const tipos = [
        ['leve_pague', { leve: 3, pague: 2 }],
        ['desconto_pct_item', { pct: '10' }],
        ['preco_fixo', { preco: '4.00' }],
        ['forma_pagamento', { forma_pagamento_id: pix, pct: '5' }],
      ] as const;
      for (const [tipo, parametros] of tipos) {
        const r = await post(token.estoquista, corpo({ tipo, parametros }));
        expect(r.status, tipo).toBe(403);
        expect(JSON.stringify(r.body)).toContain('Produtos: Alterar preço');
      }
      // Editar qualquer coisa (até só inativar) muda o preço cobrado no caixa.
      expect((await put(token.estoquista, d.id, deVolta(d, { ativo: false }))).status).toBe(403);

      const g = await criar({ nome: 'DO GERENTE', lojas: [loja1] }, token.gerente);
      expect((await put(token.gerente, g.id, deVolta(g, { prioridade: 1 }))).status).toBe(200);
      expect((await get(token.gerente, '/opcoes')).body.alteraPreco).toBe(true);
    } finally {
      await configurar({ 'geral.altera_preco_produto_erp': null });
    }
  });

  it('quem exclui sem poder mudar preço também é barrado', async () => {
    const perfil = await um(
      "insert into perfis (nome, descricao, chave_sistema) values ('so_exclui_b34', 'teste', 'so_exclui_b34') returning id",
    );
    for (const permissao of ['promocoes.ver', 'promocoes.excluir'])
      await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
        perfil,
        permissao,
      ]);
    await criarUsuario(emp.nomeBanco, { login: 'so_exclui_b34', perfil: 'so_exclui_b34', lojas: [loja1] });
    const t = await amb.entrar(emp.codigo, 'so_exclui_b34', SENHA_TESTE);
    const d = await criar({ nome: 'A EXCLUIR' });
    await configurar({ 'geral.altera_preco_produto_erp': false });
    try {
      expect((await del(t, d.id)).status).toBe(403);
    } finally {
      await configurar({ 'geral.altera_preco_produto_erp': null });
    }
    expect((await del(t, d.id)).status).toBe(204);
  });
});

describe('GET /promocoes/do-produto/:id', () => {
  const doProduto = async (id: string, t = token.admin) => {
    const r = await get(t, `/do-produto/${id}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return (r.body as PromocaoDoProduto[]).filter((p) => p.nome.startsWith('DP '));
  };

  it('pelo produto, pela categoria acima dele e a de tudo; só as vigentes e das lojas do usuário', async () => {
    await criar({ nome: 'DP direta' });
    await criar({ nome: 'DP categoria mae', itens: [{ categoriaId: cat.bebidas }] });
    await criar({ nome: 'DP outra categoria', itens: [{ categoriaId: cat.vinho }] });
    await criar({
      nome: 'DP pix',
      tipo: 'forma_pagamento',
      parametros: { forma_pagamento_id: pix, pct: '5' },
      itens: [],
    });
    await criar({ nome: 'DP encerrada', fim: '2020-01-01T00:00:00Z' });
    await criar({ nome: 'DP so da loja 2', lojas: [loja2] });
    const lata = await doProduto(prod.lata);
    expect(lata.map((p) => [p.nome, p.alcance, p.categoriaNome])).toEqual([
      ['DP categoria mae', 'categoria', 'BEBIDAS B34'],
      ['DP direta', 'produto', null],
      ['DP pix', 'todos', null],
      ['DP so da loja 2', 'produto', null],
    ]);
    expect((await doProduto(prod.lata, token.gerente)).map((p) => p.nome)).not.toContain('DP so da loja 2');
    // O combo é vendido pelos componentes: nenhuma promoção o alcança, nem a da categoria dele.
    expect(await doProduto(prod.kit)).toEqual([]);
    expect((await get(token.admin, `/do-produto/${uuidv7()}`)).status).toBe(404);
  });
});

describe('caixas: a chave e a descida', () => {
  const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
  const cabecalhos = (tk?: string) => ({
    ...(tk ? bearer(tk) : {}),
    'X-Genesis-Protocolo': '1',
    'X-Genesis-App-Versao': '0.14.0',
    'X-Genesis-Plataforma': 'windows_x64',
    'X-Requisicao-Id': uuidv7(),
    'X-Genesis-Hora-Local': new Date().toISOString(),
    'X-Genesis-Id-Hardware': ATIVAR.maquina.id_hardware,
  });

  it('desce inteira no catálogo do caixa (com os itens, a edição e a exclusão); a chave só liga com todos na R4', async () => {
    const caixa = await um('insert into caixas (loja_id, numero) values ($1, 7) returning id', [loja1]);
    const codigo = await amb
      .http()
      .post('/api/terminais/ativacoes')
      .set(bearer(token.admin))
      .send({ lojaId: loja1, caixaId: caixa, validadeHoras: 1 });
    expect(codigo.status, JSON.stringify(codigo.body)).toBe(201);
    const ativado = await amb
      .http()
      .post('/sync/ativar')
      .set(cabecalhos())
      .send({
        ...ATIVAR,
        codigo_empresa: emp.codigo,
        codigo_ativacao: codigo.body.codigo,
        requisicao_ativacao_id: uuidv7(),
        chave_backup_publica: spki(generateKeyPairSync('x25519').publicKey),
        chave_publica_terminal: { algoritmo: 'x25519', chave: spki(generateKeyPairSync('x25519').publicKey) },
      });
    expect(ativado.status, JSON.stringify(ativado.body)).toBe(201);

    type Alteracao = { tabela: string; linha: Record<string, unknown> };
    const puxar = async (desde: number) => {
      const alteracoes: Alteracao[] = [];
      let cursor = desde;
      for (;;) {
        const r = await amb
          .http()
          .get(`/sync/pull?fluxo=catalogo&desde=${cursor}&limite=500`)
          .set(cabecalhos(ativado.body.token as string));
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        alteracoes.push(...(r.body.alteracoes as Alteracao[]));
        cursor = r.body.novo_cursor as number;
        if (!r.body.tem_mais) return { alteracoes, cursor };
      }
    };
    const d = await criar({
      nome: 'DESCE',
      tipo: 'desconto_pct_item',
      parametros: { faixas: [{ qtd: 6, pct: 10 }] },
      horaInicio: '17:00',
      horaFim: '19:00',
      lojas: [loja1],
    });
    const carga = await puxar(0);
    const linha = carga.alteracoes.find((a) => a.tabela === 'promocoes' && a.linha.id === d.id)!.linha;
    expect(linha).toMatchObject({
      nome: 'DESCE',
      tipo: 'desconto_pct_item',
      parametros: { faixas: [{ qtd: '6.000', pct: '10.0000' }] },
      hora_inicio: '17:00:00',
      lojas: [loja1],
      ativo: true,
    });
    const itens = carga.alteracoes.filter(
      (a) => a.tabela === 'promocoes_itens' && a.linha.promocao_id === d.id,
    );
    expect(itens.map((i) => i.linha.produto_id)).toEqual([prod.lata]);

    await del(token.admin, d.id);
    const resto = await puxar(carga.cursor);
    const excluidas = resto.alteracoes.filter((a) => a.linha.id === d.id || a.linha.promocao_id === d.id);
    expect(excluidas).toHaveLength(2);
    expect(excluidas.every((a) => a.linha.excluido_em !== null)).toBe(true);

    // A trava dura do F3-B12: o caixa 0.14.0 cobraria sem o desconto (a fixture da ativação diz outra versão).
    await consultar(emp.nomeBanco, "update terminais set versao_app = '0.14.0'");
    const recusada = await configurar({ 'pdv.promocoes': true });
    expect(recusada.status).toBe(422);
    expect(JSON.stringify(recusada.body)).toContain(CODIGO_TERMINAIS_DESATUALIZADOS);
    expect((await get(token.admin, '/opcoes')).body.lojasDesligadas).toHaveLength(2);
    await consultar(emp.nomeBanco, 'update terminais set versao_app = $1', [VERSAO_PDV_R4]);
    expect((await configurar({ 'pdv.promocoes': true })).status).toBe(200);
    expect((await get(token.admin, '/opcoes')).body.lojasDesligadas).toEqual([]);
    expect((await configurar({ 'pdv.promocoes': null })).status).toBe(200);
  });
});
