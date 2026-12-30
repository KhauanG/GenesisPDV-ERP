/**
 * Templates de documentos (Fase 3, F3-B55; ERP 9.6 e 9.10; MD 3.1.3; D251; README da API › decisão 282): o CRUD com a
 * sanitização do HTML (XSS), o formato pelo tipo, as variáveis do catálogo (a desconhecida volta 422 com o nome), a loja
 * e o tipo imutáveis, um padrão por tipo e loja, as permissões e as lojas do usuário, a auditoria, o padrão em vigor
 * para imprimir (loja → todas) e o `impressao_venda` do seed, criado na empresa que já existia sem ser recriado.
 */
import {
  renderizarTemplate,
  valoresDaVenda,
  type PreVisualizacaoTemplate,
  type TemplateDocumentoDetalhe,
  type TemplateDocumentoResumo,
  type TemplatePadraoEmVigor,
} from '@genesis/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { posMigracaoEmpresa } from '../../src/plataforma/provisionamento.js';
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

let amb: Ambiente;
let emp: EmpresaTeste;
let loja1: string;
let loja2: string;
const token = { admin: '', gerente: '', vendedor: '', estoquista: '', soConfiguracoes: '' };

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const http = () => amb.http();
const post = (t: string, c: object) => http().post('/api/templates-documentos').set(bearer(t)).send(c);
const put = (t: string, id: string, c: object) =>
  http().put(`/api/templates-documentos/${id}`).set(bearer(t)).send(c);

const corpo = (extra: Record<string, unknown> = {}) => ({
  tipo: 'orcamento_logado',
  nome: 'Orçamento da loja',
  formato: 'html',
  conteudo: '<h1>Orçamento {{orcamento.numero}}</h1>{{itens}}<p>Total: {{totais.total}}</p>',
  lojaId: loja1,
  padrao: false,
  ...extra,
});

async function criar(
  extra: Record<string, unknown> = {},
  t = token.admin,
): Promise<TemplateDocumentoDetalhe> {
  const r = await post(t, corpo(extra));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as TemplateDocumentoDetalhe;
}

const deVolta = (d: TemplateDocumentoDetalhe, extra: Record<string, unknown> = {}) => ({
  tipo: d.tipo,
  nome: d.nome,
  descricao: d.descricao,
  assunto: d.assunto,
  formato: d.formato,
  conteudo: d.conteudo,
  lojaId: d.lojaId,
  padrao: d.padrao,
  ativo: d.ativo,
  versao: d.versao,
  ...extra,
});

async function padraoGeral(tipo: string): Promise<{ id: string; conteudo: string } | undefined> {
  const [l] = await consultar<{ id: string; conteudo: string }>(
    emp.nomeBanco,
    'select id, conteudo from templates_documentos where tipo = $1 and loja_id is null and padrao and excluido_em is null',
    [tipo],
  );
  return l;
}

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja Bairro');
  token.admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  for (const perfil of ['gerente', 'vendedor', 'estoquista'] as const) {
    await criarUsuario(emp.nomeBanco, { login: `${perfil}_b55`, perfil, lojas: [loja1] });
    token[perfil] = await amb.entrar(emp.codigo, `${perfil}_b55`, SENHA_TESTE);
  }
  // Perfil personalizado só com `configuracoes.ver`, sem `vendas.ver`: a saída do padrão pela pré-visualização.
  const [p] = await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into perfis (nome, descricao, chave_sistema) values ('teste_b55_config', 'teste', 'teste_b55_config') returning id",
  );
  await consultar(
    emp.nomeBanco,
    "insert into perfis_permissoes (perfil_id, permissao) values ($1, 'configuracoes.ver')",
    [p!.id],
  );
  await criarUsuario(emp.nomeBanco, { login: 'config_b55', perfil: 'teste_b55_config', lojas: [loja1] });
  token.soConfiguracoes = await amb.entrar(emp.codigo, 'config_b55', SENHA_TESTE);
});

/** As ações de auditoria de um template, na ordem. */
async function auditoriaDe(id: string): Promise<
  {
    acao: string;
    descricao: string;
    antes: { padrao?: boolean } | null;
    depois: { padrao?: boolean } | null;
  }[]
> {
  return consultar(
    emp.nomeBanco,
    "select acao, descricao, antes, depois from auditoria where entidade = 'templates_documentos' and registro_id = $1 order by ocorrido_em, id",
    [id],
  );
}

afterAll(async () => {
  await amb?.fechar();
});

describe('seed: impressao_venda', () => {
  it('a empresa nova já tem o padrão de todas as lojas', async () => {
    const t = await padraoGeral('impressao_venda');
    expect(t?.conteudo).toContain('{{venda.itens}}');
  });

  it('criado na empresa existente pela pós-migração, e não recriado se já houver padrão', async () => {
    const c = await conectar(emp.nomeBanco);
    try {
      const dados = {
        codigo: emp.codigo,
        razaoSocial: 'x',
        nomeFantasia: null,
        cnpj: '11222333000181',
        email: null,
        regime: 'simples_nacional' as const,
      };
      // A empresa de antes do F3-B55: o seed antigo não tinha o `impressao_venda`.
      await c.query("delete from templates_documentos where tipo = 'impressao_venda'");
      await posMigracaoEmpresa(c, dados);
      const criado = await padraoGeral('impressao_venda');
      expect(criado).toBeDefined();
      // A empresa editou o padrão: o seed de novo não cria outro nem volta o conteúdo.
      await c.query("update templates_documentos set conteudo = '<p>{{venda.total}}</p>' where id = $1", [
        criado!.id,
      ]);
      await posMigracaoEmpresa(c, dados);
      const { rows } = await c.query<{ n: number; conteudo: string }>(
        "select count(*)::int as n, max(conteudo) as conteudo from templates_documentos where tipo = 'impressao_venda' and excluido_em is null",
      );
      expect(rows[0]).toEqual({ n: 1, conteudo: '<p>{{venda.total}}</p>' });
    } finally {
      await c.end();
    }
  }, 180_000);
});

describe('gravação', () => {
  it('sanitiza o HTML: <script>, onerror e javascript: saem', async () => {
    const d = await criar({
      conteudo:
        '<p onclick="x()">Oi {{cliente.nome}}</p><script>alert(1)</script><img src=x onerror="alert(1)">' +
        '<a href="javascript:alert(1)">link</a>{{itens}}',
    });
    expect(d.conteudo).toBe('<p>Oi {{cliente.nome}}</p><a>link</a>{{itens}}');
    const [l] = await consultar<{ conteudo: string }>(
      emp.nomeBanco,
      'select conteudo from templates_documentos where id = $1',
      [d.id],
    );
    expect(l!.conteudo).not.toMatch(/script|onerror|javascript:/i);
  });

  it('variável desconhecida é recusada com o nome dela, no conteúdo e no assunto', async () => {
    const r = await post(token.admin, corpo({ conteudo: '<p>{{venda.total}} {{cliente.cpf}}</p>' }));
    expect(r.status).toBe(422);
    expect(r.body.campos.conteudo[0]).toContain('{{venda.total}}, {{cliente.cpf}}');
    const a = await post(token.admin, corpo({ assunto: 'Orçamento {{orcamento.xyz}}' }));
    expect(a.status).toBe(422);
    expect(a.body.campos.assunto[0]).toContain('{{orcamento.xyz}}');
  });

  it('o formato divergente do tipo é recusado (D251)', async () => {
    const r = await post(token.admin, corpo({ formato: 'texto' }));
    expect(r.status).toBe(422);
    expect(Object.keys(r.body.campos)).toEqual(['formato']);
    const recibo = await post(
      token.admin,
      corpo({ tipo: 'recibo_venda', formato: 'html', conteudo: '{{venda.total}}' }),
    );
    expect(recibo.status).toBe(422);
    const ok = await post(
      token.admin,
      corpo({ tipo: 'recibo_venda', formato: 'texto', conteudo: 'Total\u001b: {{venda.total}}\r\n<b>' }),
    );
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    // Texto simples: o HTML fica como texto (a impressora o imprime), o caractere de controle sai.
    expect(ok.body.conteudo).toBe('Total: {{venda.total}}\n<b>');
  });

  it('o tipo sem uso nesta fase é recusado', async () => {
    const r = await post(token.admin, corpo({ tipo: 'whatsapp_cobranca' }));
    expect(r.status).toBe(422);
  });

  it('a troca de loja e de tipo é recusada (422 legível, antes do trigger)', async () => {
    const d = await criar();
    const loja = await put(token.admin, d.id, deVolta(d, { lojaId: loja2 }));
    expect(loja.status).toBe(422);
    expect(loja.body.campos.lojaId[0]).toContain('não muda');
    const todas = await put(token.admin, d.id, deVolta(d, { lojaId: null }));
    expect(todas.status).toBe(422);
    const tipo = await put(token.admin, d.id, deVolta(d, { tipo: 'orcamento_nao_logado' }));
    expect(tipo.status).toBe(422);
    expect(tipo.body.campos.tipo).toBeDefined();
    const nome = await put(token.admin, d.id, deVolta(d, { nome: 'Outro nome' }));
    expect(nome.status, JSON.stringify(nome.body)).toBe(200);
    const velha = await put(token.admin, d.id, deVolta(d, { nome: 'De novo' }));
    expect(velha.status).toBe(409);
  });

  it('um padrão por tipo e loja: marcar outro desmarca o anterior, com a auditoria dele', async () => {
    const a = await criar({ tipo: 'orcamento_nao_logado', padrao: true, nome: 'A' });
    const b = await criar({ tipo: 'orcamento_nao_logado', padrao: true, nome: 'B' });
    const padroes = await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from templates_documentos where tipo = 'orcamento_nao_logado' and loja_id = $1 and padrao and excluido_em is null",
      [loja1],
    );
    expect(padroes.map((p) => p.id)).toEqual([b.id]);
    // O de todas as lojas continua padrão: é outro escopo.
    expect(await padraoGeral('orcamento_nao_logado')).toBeDefined();
    const r = await http().get(`/api/templates-documentos/${a.id}`).set(bearer(token.admin));
    expect(r.body.padrao).toBe(false);
    // A retirada da marca fica no histórico de A (antes × depois), não só na criação de B.
    const audA = await auditoriaDe(a.id);
    expect(audA.map((l) => l.acao)).toEqual(['criar', 'editar']);
    expect(audA[1]!.descricao).toContain('padrão retirado');
    expect([audA[1]!.antes?.padrao, audA[1]!.depois?.padrao]).toEqual([true, false]);
  });

  it('marcar como padrão um template já gravado (PUT) desmarca o anterior e audita os dois', async () => {
    const a = await criar({ tipo: 'orcamento_nao_logado', lojaId: loja2, padrao: true, nome: 'A2' });
    const b = await criar({ tipo: 'orcamento_nao_logado', lojaId: loja2, padrao: false, nome: 'B2' });
    const r = await put(token.admin, b.id, deVolta(b, { padrao: true }));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as TemplateDocumentoDetalhe).padrao).toBe(true);
    const doA = await http().get(`/api/templates-documentos/${a.id}`).set(bearer(token.admin));
    expect(doA.body.padrao).toBe(false);
    expect((await auditoriaDe(a.id)).map((l) => l.acao)).toEqual(['criar', 'editar']);
    expect((await auditoriaDe(b.id)).map((l) => l.acao)).toEqual(['criar', 'editar']);
  });

  it('o padrão inativo é recusado (422 em ativo)', async () => {
    const r = await post(token.admin, corpo({ padrao: true, ativo: false }));
    expect(r.status).toBe(422);
    expect(r.body.campos.ativo).toEqual(['O template padrão precisa estar ativo']);
  });

  it('o padrão de todas as lojas só sai marcando outro; o novo padrão geral desmarca o antigo', async () => {
    const geral = await padraoGeral('orcamento_logado');
    const d = (await http().get(`/api/templates-documentos/${geral!.id}`).set(bearer(token.admin)))
      .body as TemplateDocumentoDetalhe;
    expect((await put(token.admin, d.id, deVolta(d, { padrao: false }))).status).toBe(422);
    expect((await put(token.admin, d.id, deVolta(d, { ativo: false }))).status).toBe(422);
    expect((await http().delete(`/api/templates-documentos/${d.id}`).set(bearer(token.admin))).status).toBe(
      422,
    );
    const novo = await criar({ lojaId: null, padrao: true, nome: 'Novo geral' });
    expect((await padraoGeral('orcamento_logado'))!.id).toBe(novo.id);
    // O antigo, já sem a marca, sai.
    expect((await http().delete(`/api/templates-documentos/${d.id}`).set(bearer(token.admin))).status).toBe(
      204,
    );
  });

  it('auditoria da criação, da alteração e da exclusão', async () => {
    const d = await criar({ nome: 'Auditado' });
    await put(token.admin, d.id, deVolta(d, { nome: 'Auditado 2' }));
    expect((await http().delete(`/api/templates-documentos/${d.id}`).set(bearer(token.admin))).status).toBe(
      204,
    );
    const linhas = await consultar<{ acao: string; descricao: string }>(
      emp.nomeBanco,
      "select acao, descricao from auditoria where entidade = 'templates_documentos' and registro_id = $1 order by ocorrido_em, id",
      [d.id],
    );
    expect(linhas.map((l) => l.acao)).toEqual(['criar', 'editar', 'excluir']);
    expect(linhas[1]!.descricao).toContain('Auditado 2');
  });
});

describe('permissões e lojas', () => {
  it('sem configuracoes.editar: 403 ao gravar; sem configuracoes.ver: 403 ao listar', async () => {
    expect((await post(token.vendedor, corpo())).status).toBe(403);
    expect((await http().get('/api/templates-documentos').set(bearer(token.estoquista))).status).toBe(403);
  });

  it('loja não permitida: 403 ao gravar, ao abrir e fora da listagem', async () => {
    expect((await post(token.gerente, corpo({ lojaId: loja2 }))).status).toBe(403);
    const daLoja2 = await criar({ lojaId: loja2, nome: 'Só da loja 2' });
    expect(
      (await http().get(`/api/templates-documentos/${daLoja2.id}`).set(bearer(token.gerente))).status,
    ).toBe(403);
    expect((await put(token.gerente, daLoja2.id, deVolta(daLoja2, { nome: 'x' }))).status).toBe(403);
    const lista = (await http().get('/api/templates-documentos').set(bearer(token.gerente)))
      .body as TemplateDocumentoResumo[];
    expect(lista.some((t) => t.id === daLoja2.id)).toBe(false);
    expect(lista.some((t) => t.lojaId === null && t.tipo === 'impressao_venda')).toBe(true);
    // O gerente grava na loja dele.
    expect((await post(token.gerente, corpo({ nome: 'Do gerente' }))).status).toBe(201);
  });
});

describe('padrão em vigor e impressão', () => {
  it('o da loja vence o de todas; sem o da loja, o de todas; com os valores da loja', async () => {
    const geral = await padraoGeral('impressao_venda');
    const daLoja = await criar({
      tipo: 'impressao_venda',
      lojaId: loja1,
      padrao: true,
      nome: 'Venda da loja',
      conteudo: '<p>{{loja.nome}} {{venda.numero}}</p>{{itens}}<p>{{totais.total}}</p>',
    });
    const l1 = await http()
      .get('/api/templates-documentos/padrao')
      .query({ tipo: 'impressao_venda', lojaId: loja1 })
      .set(bearer(token.vendedor));
    expect(l1.status, JSON.stringify(l1.body)).toBe(200);
    const corpo1 = l1.body as TemplatePadraoEmVigor;
    expect(corpo1.template?.id).toBe(daLoja.id);
    expect(corpo1.valoresBase['loja.nome']).toBe('Loja Centro');
    expect(corpo1.valoresBase['loja.endereco']).toContain('São Paulo/SP');
    expect(corpo1.valoresBase['configuracao.vendas.titulo_recibo']).toBe('COMPROVANTE DE VENDA');
    expect(corpo1.fuso).toBe('America/Sao_Paulo');
    const l2 = await http()
      .get('/api/templates-documentos/padrao')
      .query({ tipo: 'impressao_venda', lojaId: loja2 })
      .set(bearer(token.admin));
    expect((l2.body as TemplatePadraoEmVigor).template?.id).toBe(geral!.id);

    // Imprimir a venda usa o padrão: os valores escapados, os itens em tabela.
    const html = renderizarTemplate(
      'impressao_venda',
      corpo1.template!.conteudo,
      valoresDaVenda(
        {
          numeroExibicao: '00-000007',
          finalizadaEm: '2026-12-28T13:00:00Z',
          iniciadaEm: '2026-12-28T13:00:00Z',
          vendedorNome: null,
          operadorNome: 'Admin',
          clienteNome: '<script>x</script>',
          nomeNota: null,
          cpfCnpjNota: null,
          observacao: null,
          subtotalBruto: '10.00',
          descontoItens: '0',
          descontoTotal: '0',
          acrescimoTotal: '0',
          total: '10.00',
          itens: [
            {
              produtoCodigo: 1,
              descricao: 'LATA',
              quantidade: '2',
              unidade: 'UN',
              precoUnitario: '5.00',
              descontoItem: '0',
              descontoRateado: '0',
              valorLiquido: '10.00',
              cancelado: false,
            },
          ],
          pagamentos: [],
        },
        corpo1.valoresBase,
        corpo1.fuso,
      ),
    );
    expect(html).toContain('<p>Loja Centro 00-000007</p><table class="itens">');
    expect(html).toContain('<p>R$ 10,00</p>');
  });

  it('o padrão pede a permissão do documento (ou configuracoes.ver) e a loja permitida', async () => {
    const padrao = (t: string, tipo: string, lojaId = loja1) =>
      http().get('/api/templates-documentos/padrao').query({ tipo, lojaId }).set(bearer(t));
    expect((await padrao(token.estoquista, 'impressao_venda')).status).toBe(403);
    expect((await padrao(token.vendedor, 'orcamento_logado', loja2)).status).toBe(403);
    // O vendedor (vendas.ver e orcamentos.ver, sem configuracoes.ver) lê os da venda e do orçamento, e não os do
    // financeiro nem o do e-mail.
    expect((await padrao(token.vendedor, 'recibo_venda')).status).toBe(200);
    expect((await padrao(token.vendedor, 'orcamento_nao_logado')).status).toBe(200);
    for (const tipo of ['recibo_receber', 'recibo_pagar', 'email_cliente']) {
      expect((await padrao(token.vendedor, tipo)).status, tipo).toBe(403);
    }
    // Só configuracoes.ver (sem vendas.ver) basta em qualquer tipo: a pré-visualização do editor.
    expect((await padrao(token.soConfiguracoes, 'impressao_venda')).status).toBe(200);
    expect((await padrao(token.soConfiguracoes, 'recibo_pagar')).status).toBe(200);
  });

  it('sem padrão ativo do tipo: template nulo, com os valores da loja', async () => {
    // Fora da API (que não deixa o padrão geral sem marca): o tipo fica sem nenhum padrão em vigor.
    await consultar(
      emp.nomeBanco,
      "update templates_documentos set padrao = false where tipo = 'recibo_pagar' and padrao and excluido_em is null",
    );
    const r = await http()
      .get('/api/templates-documentos/padrao')
      .query({ tipo: 'recibo_pagar', lojaId: loja1 })
      .set(bearer(token.admin));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const corpo1 = r.body as TemplatePadraoEmVigor;
    expect(corpo1.template).toBeNull();
    expect(corpo1.valoresBase['loja.nome']).toBe('Loja Centro');
  });

  it('pré-visualização: sanitizada, com os dados de exemplo e as desconhecidas', async () => {
    const r = await http().post('/api/templates-documentos/pre-visualizar').set(bearer(token.gerente)).send({
      tipo: 'orcamento_logado',
      conteudo: '<p onmouseover="x()">{{cliente.nome}}</p><script>x</script>{{orcamento.inexistente}}',
      assunto: 'Orçamento {{orcamento.numero}}',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({
      formato: 'html',
      conteudo: '<p>Maria Exemplo</p>',
      assunto: 'Orçamento 1024',
      desconhecidas: ['orcamento.inexistente'],
      // F3-B76: o mesmo HTML sanitizado como o caixa o imprime na térmica (a desconhecida sai vazia, e a linha some).
      termico: expect.stringMatching(
        /^Maria Exemplo\n-{48}\n.*ORC01024.*\n\n.*Documento não fiscal/s,
      ) as unknown,
    });
    const venda = await http()
      .post('/api/templates-documentos/pre-visualizar')
      .set(bearer(token.gerente))
      .send({
        tipo: 'impressao_venda',
        conteudo: '<p>{{venda.numero}}</p>',
      });
    expect(venda.status, JSON.stringify(venda.body)).toBe(200);
    expect((venda.body as PreVisualizacaoTemplate).termico).toBeNull();
  });
});
