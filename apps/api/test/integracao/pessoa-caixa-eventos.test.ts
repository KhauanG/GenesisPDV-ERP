/**
 * Handler do `pessoa.criada_no_caixa` (Fase 3, F3-B37; SYNC 9.18; MD 3.5.2, 4.4.9; D83, D205, D206), pelo push real:
 * o CPF novo (a pessoa com o id local, `origem = 'pdv'`, o terminal, o código, o limite padrão da loja e as filhas); o
 * CPF de um cliente que já existe (junta só o vazio, nunca o limite, e grava o alias); dois caixas com o mesmo CPF ao
 * mesmo tempo; o caixa contra o `POST /pessoas` e contra o fornecedor rápido ao mesmo tempo (sem deadlock, uma pessoa
 * só); o 23505 forçado (o SAVEPOINT volta e junta); o CPF de uma pessoa excluída (pessoa nova, nenhum alias, o histórico
 * dela no Produtos x Clientes igual); sem CPF; o endereço incompleto e o município de outra UF; o limite padrão 0 e
 * acima de 0 (a relevância `crediario`); a repetição; a venda retida pela pessoa e liberada pelo reprocessamento com o
 * cliente definitivo; o alias descendo no fluxo `pessoas`; o resumo da fila de decisão; o município fora da faixa
 * do IBGE (acima de `integer`); o id local de uma pessoa do ERP ou de outro caixa (`AGREGADO_DIVERGENTE`); o autor que
 * não existe em `usuarios`; o limite padrão ilegível; e o tipo em `versoes_schema` desde o F3-B53. Cada teste usa um caixa e um terminal só seus (`novoPonto`) e CPFs próprios (`cpfTeste`).
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  CONTRATOS_EVENTOS,
  jcs,
  respostaPullSchema,
  respostaPushSchema,
  validarCpf,
  type Ativar,
  type PayloadPessoaCriadaNoCaixa,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carregarTerminalDoEvento } from '../../src/sync/aplicacao.js';
import type { EnvelopeEvento } from '../../src/sync/contratos.js';
import { versoesSchemaAceitas } from '../../src/sync/eventos.js';
import { gravarPessoaCaixa, prepararPessoa } from '../../src/sync/handlers/pessoas.js';
import type { ContextoEmpresa } from '../../src/tenancy/contexto.js';
import { consultar, criarAmbiente, criarLoja, type Ambiente, type EmpresaTeste } from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
const FIXTURE_PESSOA = JSON.parse(
  readFileSync(new URL('pessoa.criada_no_caixa.payload.json', FIXTURES), 'utf8'),
) as PayloadPessoaCriadaNoCaixa;

let amb: Ambiente;
let emp: EmpresaTeste;
let contexto: ContextoEmpresa;
let loja: string;
let lojaComLimite: string;
let lojaLimiteIlegivel: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let un: string;

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const bearer = () => ({ Authorization: `Bearer ${tokenAdmin}` });
const agora = () => new Date().toISOString();
/** `aaaa-mm-dd` de hoje (UTC) mais `n` dias: a janela do relatório em volta do dia operacional das vendas. */
const dia = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

/** CPF de teste válido e único na suíte (9 dígitos da sequência + os verificadores). */
let baseCpf = 100_000_000;
function cpfTeste(): string {
  for (;;) {
    const base = String(++baseCpf).padStart(9, '0');
    const dv = (b: string) => {
      const soma = [...b].reduce((s, d, i) => s + Number(d) * (b.length + 1 - i), 0);
      const r = (soma * 10) % 11;
      return r === 10 ? 0 : r;
    };
    const d1 = dv(base);
    const cpf = `${base}${d1}${dv(`${base}${d1}`)}`;
    if (validarCpf(cpf)) return cpf;
  }
}
const mascara = (cpf: string) => `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`;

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
  loja: string;
  caixa: string;
  numero: number;
  terminal: string;
  token: string;
  seq: number;
  venda: number;
  sessao: string;
}

let numeroCaixa = 0;

/** Um caixa com o terminal ativado pelo `/sync/ativar` real e o turno aberto. */
async function novoPonto(lojaDoPonto = loja): Promise<Ponto> {
  const numero = ++numeroCaixa;
  const [{ id: caixa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
    [lojaDoPonto, numero, `Caixa ${String(numero).padStart(2, '0')}`],
  )) as [{ id: string }];
  const g = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set(bearer())
    .send({ lojaId: lojaDoPonto, caixaId: caixa, descricao: 'PC do balcão', validadeHoras: 24 });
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
    loja: lojaDoPonto,
    caixa,
    numero,
    terminal: r.body.terminal_id,
    token: r.body.token,
    seq: 0,
    venda: 0,
    sessao: uuidv7(),
  };
  const [aberto] = await pushOk(p, [
    evento(p, 'caixa.aberto', {
      sessoes_caixa: {
        id: p.sessao,
        loja_id: p.loja,
        caixa_id: p.caixa,
        numero_caixa: p.numero,
        terminal_id: p.terminal,
        operador_id: operador,
        status: 'aberta',
        dia_operacional: agora().slice(0, 10),
        aberta_em: agora(),
        fundo_troco: '0.00',
      },
      movimentos_caixa: [],
    }),
  ]);
  expect(aberto, JSON.stringify(aberto)).toMatchObject({ status: 'aplicado' });
  return p;
}

/** Envelope do contrato; `hashErrado` leva o evento a `erro` `PAYLOAD_INVALIDO` sem aplicar (SYNC 8.1). */
function evento(
  p: Ponto,
  tipo: keyof typeof CONTRATOS_EVENTOS,
  payload: Payload,
  opcoes: { hashErrado?: boolean; usuarioId?: string | null } = {},
) {
  const contrato = CONTRATOS_EVENTOS[tipo];
  return {
    evento_id: uuidv7(),
    sequencia: ++p.seq,
    tipo,
    versao_schema: 1,
    agregado_tipo: contrato.agregadoTipo,
    agregado_id: (contrato.agregadoId as (x: unknown) => string)(payload),
    dependencias:
      tipo === 'venda.finalizada' ? [{ agregado_tipo: 'sessao_caixa', agregado_id: p.sessao }] : [],
    ocorrido_em: agora(),
    relogio_confiavel: true,
    usuario_id: opcoes.usuarioId === undefined ? operador : opcoes.usuarioId,
    contexto: { loja_id: p.loja, caixa_id: p.caixa, numero_caixa: p.numero, versao_app: '1.0.0' },
    payload,
    payload_sha256: createHash('sha256')
      .update(`${jcs(payload)}${opcoes.hashErrado ? 'x' : ''}`, 'utf8')
      .digest('hex'),
  };
}

const push = (p: Ponto, eventos: unknown[]) =>
  amb
    .http()
    .post('/sync/push')
    .set(cabecalhos(p.token))
    .send({ lote_id: uuidv7(), terminal_id: p.terminal, enviado_em: agora(), eventos });

type Resultado = { status: string; erro?: { codigo: string }; resultado?: Record<string, unknown> };

async function pushOk(p: Ponto, eventos: unknown[]): Promise<Resultado[]> {
  const r = await push(p, eventos);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  respostaPushSchema.parse(r.body);
  return r.body.resultados as Resultado[];
}

/** O cadastro rápido da fixture com um id local novo e o que o teste muda. */
function cadastro(mudar: (p: PayloadPessoaCriadaNoCaixa) => void = () => {}): PayloadPessoaCriadaNoCaixa {
  const p = structuredClone(FIXTURE_PESSOA);
  p.pessoas_locais.id = uuidv7();
  p.pessoas_locais.criado_em = agora();
  p.pessoas_locais.criado_por_id = operador;
  mudar(p);
  return p;
}

const comCpf = (cpf: string | null, nome = 'CLIENTE DO CAIXA') =>
  cadastro((p) => {
    p.pessoas_locais.cpf_cnpj = cpf;
    p.pessoas_locais.nome = nome;
  });

async function criarNoCaixa(p: Ponto, payload: PayloadPessoaCriadaNoCaixa): Promise<Resultado> {
  const [r] = await pushOk(p, [evento(p, 'pessoa.criada_no_caixa', payload as unknown as Payload)]);
  return r!;
}

/** Uma venda finalizada com um item e o cliente informado; total pago em dinheiro. */
function venda(p: Ponto, produto: string, clienteId: string | null) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = agora();
  return {
    vendas: {
      id,
      numero,
      numero_exibicao: `L01-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
      loja_id: p.loja,
      caixa_id: p.caixa,
      numero_caixa: p.numero,
      terminal_id: p.terminal,
      sessao_caixa_id: p.sessao,
      tipo: 'pdv',
      status: 'finalizada',
      dia_operacional: finalizada.slice(0, 10),
      operador_id: operador,
      cliente_id: clienteId,
      subtotal_bruto: '5.00',
      total: '5.00',
      iniciada_em: finalizada,
      finalizada_em: finalizada,
    },
    itens_venda: [
      {
        id: uuidv7(),
        venda_id: id,
        sequencia: 1,
        produto_id: produto,
        descricao: 'ITEM DE TESTE',
        unidade: 'UN',
        quantidade: '1.000',
        preco_tabela: '5.0000',
        preco_unitario: '5.0000',
        valor_bruto: '5.00',
        valor_liquido: '5.00',
        incluido_em: finalizada,
        componentes_estoque: [],
      },
    ],
    pagamentos_venda: [
      {
        id: uuidv7(),
        venda_id: id,
        sequencia: 1,
        forma_pagamento_id: dinheiro,
        descricao_forma: 'Dinheiro',
        meio_pagamento_fiscal: '01',
        tipo_forma: 'dinheiro',
        valor: '5.00',
        lanca_quitada: true,
      },
    ],
    vasilhames: [],
  };
}

async function criarProduto(nome: string): Promise<string> {
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ nome, unidadeId: un, precoVenda: '5', precoCusto: '2' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

async function pessoaDoErp(corpo: Payload): Promise<string> {
  const r = await amb
    .http()
    .post('/api/pessoas')
    .set(bearer())
    .send({ categorias: ['cliente'], ...corpo });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

interface PessoaGravada {
  id: string;
  codigo: number;
  tipo: string;
  nome: string;
  cpf_cnpj: string | null;
  nascimento: string | null;
  limite_compras: string;
  origem: string;
  origem_terminal_id: string | null;
  criado_por_id: string | null;
  busca: string;
}

const pessoasDoDocumento = (doc: string) =>
  consultar<PessoaGravada>(
    emp.nomeBanco,
    `select id, codigo, tipo, nome, cpf_cnpj, nascimento::text, limite_compras::text, origem, origem_terminal_id,
            criado_por_id, busca
       from pessoas where cpf_cnpj = $1 and excluido_em is null`,
    [doc],
  );

const pessoa = async (id: string) =>
  (
    await consultar<PessoaGravada>(
      emp.nomeBanco,
      `select id, codigo, tipo, nome, cpf_cnpj, nascimento::text, limite_compras::text, origem, origem_terminal_id,
              criado_por_id, busca
         from pessoas where id = $1`,
      [id],
    )
  )[0];

const aliasesDe = (aliasId: string) =>
  consultar<{ pessoa_id: string; terminal_id: string | null; motivo: string }>(
    emp.nomeBanco,
    'select pessoa_id, terminal_id, motivo from pessoas_aliases where alias_id = $1',
    [aliasId],
  );

async function filhas(id: string) {
  const q = (tabela: string, colunas: string) =>
    consultar<Record<string, unknown>>(
      emp.nomeBanco,
      `select ${colunas} from ${tabela} where pessoa_id = $1 and excluido_em is null order by criado_em`,
      [id],
    );
  return {
    categorias: (await q('pessoas_categorias', 'categoria')).map((l) => l.categoria),
    telefones: await q('pessoas_telefones', 'ddd, numero, tipo, principal'),
    emails: (await q('pessoas_emails', 'email')).map((l) => l.email),
    enderecos: await q(
      'pessoas_enderecos',
      'tipo, cep, logradouro, numero, complemento, bairro, uf, municipio_ibge, referencia',
    ),
  };
}

const relevancias = (id: string) =>
  consultar<{ loja_id: string | null; motivo: string }>(
    emp.nomeBanco,
    `select loja_id, motivo from pessoas_relevancia_loja where pessoa_id = $1 and excluido_em is null
      order by motivo`,
    [id],
  );

const auditoriasDe = (id: string) =>
  consultar<{ acao: string; localizacao: string; descricao: string | null; depois: Record<string, unknown> }>(
    emp.nomeBanco,
    `select acao, localizacao, descricao, depois from auditoria
      where entidade = 'pessoas' and registro_id = $1 order by ocorrido_em, id`,
    [id],
  );

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  lojaComLimite = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
  // D206: o cliente criado no caixa da Loja 2 nasce com R$ 150,00 de limite (crediário); o da Loja 1, com o padrão 0.
  await consultar(
    emp.nomeBanco,
    `insert into configuracoes (chave, escopo, loja_id, valor) values ('pdv.limite_padrao_cliente_pdv', 'loja', $1, '"150.00"')`,
    [lojaComLimite],
  );
  // Um valor gravado que não é dinheiro (planilha antiga, edição à mão) não vale: o cliente nasce com R$ 0,00.
  lojaLimiteIlegivel = await criarLoja(emp.nomeBanco, 3, 'Loja 3 - Feira');
  await consultar(
    emp.nomeBanco,
    `insert into configuracoes (chave, escopo, loja_id, valor) values ('pdv.limite_padrao_cliente_pdv', 'loja', $1, '"abc"')`,
    [lojaLimiteIlegivel],
  );
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  [{ id: operador }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from usuarios where login = 'admin'",
  )) as [{ id: string }];
  [{ id: dinheiro }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'dinheiro' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  const unidades = (await amb.http().get('/api/referencias/unidades').set(bearer())).body as Array<{
    id: string;
    sigla: string;
  }>;
  un = unidades.find((u) => u.sigla === 'UN')!.id;
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('catálogo (F3-B37)', () => {
  it('o tipo entra em versoes_schema na v1 desde o F3-B53 (release R4, o caixa 0.15.0 com o cadastro rápido)', () => {
    expect(versoesSchemaAceitas()['pessoa.criada_no_caixa']).toEqual([1]);
  });
});

describe('CPF novo ou sem documento', () => {
  it('cria a pessoa com o id local, origem pdv, o terminal, o código, o limite 0 e as filhas; a repetição devolve o mesmo', async () => {
    const p = await novoPonto();
    const cpf = cpfTeste();
    const payload = cadastro((c) => {
      c.pessoas_locais.cpf_cnpj = mascara(cpf);
      c.nascimento = '1990-05-17';
    });
    const id = payload.pessoas_locais.id;
    const r = await criarNoCaixa(p, payload);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { pessoa_id_final: id, mesclada: false, motivo: 'criada', relevancia_compra: 'criada' },
    });
    expect(r.resultado).not.toHaveProperty('higienizados');
    const gravada = await pessoa(id);
    expect(gravada).toMatchObject({
      tipo: 'PF',
      nome: 'JOAO DA SILVA',
      cpf_cnpj: cpf,
      nascimento: '1990-05-17',
      limite_compras: '0.00',
      origem: 'pdv',
      origem_terminal_id: p.terminal,
      criado_por_id: operador,
      busca: `joao da silva ${cpf}`,
    });
    expect(r.resultado!.codigo).toBe(gravada!.codigo);
    expect(await filhas(id)).toEqual({
      categorias: ['cliente'],
      telefones: [{ ddd: '11', numero: '987654321', tipo: 'celular', principal: true }],
      emails: ['joao@example.com'],
      enderecos: [
        {
          tipo: 'principal',
          cep: '01001000',
          logradouro: 'PRACA DA SE',
          numero: '100',
          complemento: null,
          bairro: 'SE',
          uf: 'SP',
          municipio_ibge: 3550308,
          referencia: 'Ao lado da banca',
        },
      ],
    });
    // Limite padrão 0: só a `compra` da loja do terminal, para descer aos caixas dela.
    expect(await relevancias(id)).toEqual([{ loja_id: loja, motivo: 'compra' }]);
    expect(await auditoriasDe(id)).toMatchObject([
      {
        acao: 'criar',
        localizacao: 'PDV › Cadastro rápido de cliente',
        depois: { codigo: gravada!.codigo, limite_compras: '0.00', categorias: ['cliente'] },
      },
    ]);
    expect((await auditoriasDe(id))[0]!.depois).not.toHaveProperty('documento_de_pessoa_excluida');

    // Repetição (SYNC 8.4): outro evento com o mesmo id local devolve a mesma pessoa, sem gravar nada.
    const [rep] = await pushOk(p, [evento(p, 'pessoa.criada_no_caixa', payload as unknown as Payload)]);
    expect(rep).toMatchObject({
      status: 'aplicado',
      resultado: { pessoa_id_final: id, mesclada: false, codigo: gravada!.codigo, ja_existia: true },
    });
    expect(await pessoasDoDocumento(cpf)).toHaveLength(1);
    expect(await auditoriasDe(id)).toHaveLength(1);
  });

  it('sem CPF, com o CPF de dígito errado, o endereço incompleto e o e-mail inválido: cria sem eles, com higienizados', async () => {
    const p = await novoPonto();
    const sem = cadastro((c) => {
      c.pessoas_locais.cpf_cnpj = null;
      c.pessoas_locais.nome = 'CLIENTE SEM DOCUMENTO';
      c.pessoas_locais.endereco!.numero = null;
    });
    const r1 = await criarNoCaixa(p, sem);
    expect(r1).toMatchObject({
      status: 'aplicado',
      resultado: { mesclada: false, motivo: 'criada', higienizados: ['endereco'] },
    });
    expect(await pessoa(sem.pessoas_locais.id)).toMatchObject({ cpf_cnpj: null, tipo: 'PF' });
    expect((await filhas(sem.pessoas_locais.id)).enderecos).toEqual([]);

    const errado = cadastro((c) => {
      c.pessoas_locais.cpf_cnpj = '52998224726';
      c.pessoas_locais.email = 'sem-arroba';
      c.pessoas_locais.nome = '';
    });
    const r2 = await criarNoCaixa(p, errado);
    expect(r2).toMatchObject({
      status: 'aplicado',
      resultado: { mesclada: false, higienizados: ['cpf_cnpj', 'nome', 'email'] },
    });
    expect(await pessoa(errado.pessoas_locais.id)).toMatchObject({
      cpf_cnpj: null,
      nome: 'CLIENTE CADASTRADO NO CAIXA',
    });
    expect((await filhas(errado.pessoas_locais.id)).emails).toEqual([]);
    expect((await auditoriasDe(errado.pessoas_locais.id))[0]!.depois).toMatchObject({
      higienizados: ['cpf_cnpj', 'nome', 'email'],
    });
  });

  it('o município de outra UF fica de fora (o endereço inteiro), sem recusar o cadastro', async () => {
    const p = await novoPonto();
    const payload = cadastro((c) => {
      c.pessoas_locais.cpf_cnpj = cpfTeste();
      c.pessoas_locais.endereco!.uf = 'PR';
    });
    const r = await criarNoCaixa(p, payload);
    expect(r).toMatchObject({ status: 'aplicado', resultado: { higienizados: ['endereco'] } });
    expect((await filhas(payload.pessoas_locais.id)).enderecos).toEqual([]);
  });

  it('o município fora dos 7 dígitos do IBGE (acima de integer) tira o endereço, sem 22003 nem erro', async () => {
    const p = await novoPonto();
    for (const municipio of [35503080000, 3000000000]) {
      const payload = cadastro((c) => {
        c.pessoas_locais.cpf_cnpj = cpfTeste();
        c.pessoas_locais.endereco!.municipio_ibge = municipio;
      });
      const r = await criarNoCaixa(p, payload);
      expect(r, JSON.stringify(r)).toMatchObject({
        status: 'aplicado',
        resultado: { mesclada: false, higienizados: ['endereco'] },
      });
      expect((await filhas(payload.pessoas_locais.id)).enderecos).toEqual([]);
    }
  });

  it('o autor que não existe em usuarios cai no usuario_id do envelope; sem nenhum dos dois, fica nulo', async () => {
    const p = await novoPonto();
    const payload = cadastro((c) => {
      c.pessoas_locais.cpf_cnpj = cpfTeste();
      c.pessoas_locais.criado_por_id = uuidv7();
    });
    const r = await criarNoCaixa(p, payload);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { mesclada: false } });
    expect(await pessoa(payload.pessoas_locais.id)).toMatchObject({ criado_por_id: operador });

    const semAutor = cadastro((c) => {
      c.pessoas_locais.cpf_cnpj = cpfTeste();
      c.pessoas_locais.criado_por_id = uuidv7();
    });
    const [r2] = await pushOk(p, [
      evento(p, 'pessoa.criada_no_caixa', semAutor as unknown as Payload, { usuarioId: uuidv7() }),
    ]);
    expect(r2, JSON.stringify(r2)).toMatchObject({ status: 'aplicado', resultado: { mesclada: false } });
    expect(await pessoa(semAutor.pessoas_locais.id)).toMatchObject({ criado_por_id: null });
  });

  it('o limite padrão ilegível na loja do terminal vale R$ 0,00 (sem crediário)', async () => {
    const p = await novoPonto(lojaLimiteIlegivel);
    const payload = comCpf(cpfTeste());
    const r = await criarNoCaixa(p, payload);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { mesclada: false } });
    expect(await pessoa(payload.pessoas_locais.id)).toMatchObject({ limite_compras: '0.00' });
    expect(await relevancias(payload.pessoas_locais.id)).toEqual([
      { loja_id: lojaLimiteIlegivel, motivo: 'compra' },
    ]);
  });

  it('o id local de uma pessoa do ERP ou de outro caixa: AGREGADO_DIVERGENTE, sem tomar o cadastro', async () => {
    const [a, b] = await Promise.all([novoPonto(), novoPonto()]);
    const doErp = await pessoaDoErp({ nome: 'Cliente do ERP' });
    const antes = await pessoa(doErp);
    const contraErp = comCpf(cpfTeste());
    contraErp.pessoas_locais.id = doErp;
    const r1 = await criarNoCaixa(a!, contraErp);
    expect(r1, JSON.stringify(r1)).toMatchObject({
      status: 'rejeitado',
      erro: { codigo: 'AGREGADO_DIVERGENTE' },
    });
    expect(await pessoa(doErp)).toEqual(antes);
    expect(await aliasesDe(doErp)).toEqual([]);

    // O cadastro do caixa A, mandado de novo pelo caixa B com o mesmo id local.
    const doCaixaA = comCpf(cpfTeste());
    expect(await criarNoCaixa(a!, doCaixaA)).toMatchObject({ status: 'aplicado' });
    const gravadaA = await pessoa(doCaixaA.pessoas_locais.id);
    const r2 = await criarNoCaixa(b!, doCaixaA);
    expect(r2, JSON.stringify(r2)).toMatchObject({
      status: 'rejeitado',
      erro: { codigo: 'AGREGADO_DIVERGENTE' },
    });
    expect(await pessoa(doCaixaA.pessoas_locais.id)).toEqual(gravadaA);
    expect(gravadaA).toMatchObject({ origem: 'pdv', origem_terminal_id: a!.terminal });
  });

  it('limite padrão acima de 0 na loja do terminal: o limite e a relevância crediario', async () => {
    const p = await novoPonto(lojaComLimite);
    const payload = comCpf(cpfTeste());
    const r = await criarNoCaixa(p, payload);
    expect(r).toMatchObject({ status: 'aplicado', resultado: { mesclada: false } });
    expect(await pessoa(payload.pessoas_locais.id)).toMatchObject({ limite_compras: '150.00' });
    expect(await relevancias(payload.pessoas_locais.id)).toEqual([
      { loja_id: lojaComLimite, motivo: 'compra' },
      { loja_id: null, motivo: 'crediario' },
    ]);
  });
});

describe('CPF de um cliente que já existe (F3-Q12, D83)', () => {
  it('junta: preenche só o vazio, nunca o nome nem o limite, e grava o alias; a repetição devolve a junção', async () => {
    const p = await novoPonto(lojaComLimite);
    const cpf = cpfTeste();
    const existente = await pessoaDoErp({
      nome: 'Maria Cadastrada no ERP',
      cpfCnpj: mascara(cpf),
      limiteCompras: '40.00',
      categorias: ['fornecedor'],
      telefones: [{ ddd: '41', numero: '33334444', principal: true }],
    });
    const payload = comCpf(cpf, 'MARIA DO CAIXA');
    payload.nascimento = '1985-01-31';
    const r = await criarNoCaixa(p, payload);
    const codigo = (await pessoa(existente))!.codigo;
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { pessoa_id_final: existente, mesclada: true, codigo, motivo: 'mesclada_cpf' },
    });
    // Nenhuma pessoa com o id local: as vendas com ele resolvem pelo alias.
    expect(await pessoa(payload.pessoas_locais.id)).toBeUndefined();
    expect(await aliasesDe(payload.pessoas_locais.id)).toEqual([
      { pessoa_id: existente, terminal_id: p.terminal, motivo: 'mesclada_cpf' },
    ]);
    expect(await pessoa(existente)).toMatchObject({
      nome: 'Maria Cadastrada no ERP',
      limite_compras: '40.00',
      nascimento: '1985-01-31',
      origem: 'erp',
    });
    const f = await filhas(existente);
    expect(f.categorias).toEqual(['fornecedor', 'cliente']);
    // O telefone do ERP fica; o e-mail e o endereço, vazios, vêm do caixa.
    expect(f.telefones).toEqual([{ ddd: '41', numero: '33334444', tipo: 'celular', principal: true }]);
    expect(f.emails).toEqual(['joao@example.com']);
    expect(f.enderecos).toHaveLength(1);
    // O limite do ERP (> 0) já dava a `crediario`; a `compra` vem da loja do terminal.
    expect(await relevancias(existente)).toEqual([
      { loja_id: lojaComLimite, motivo: 'compra' },
      { loja_id: null, motivo: 'crediario' },
    ]);
    expect((await auditoriasDe(existente)).at(-1)).toMatchObject({
      acao: 'editar',
      localizacao: 'PDV › Cadastro rápido de cliente',
      depois: {
        alias_id: payload.pessoas_locais.id,
        motivo: 'mesclada_cpf',
        preenchidos: ['nascimento', 'categoria', 'email', 'endereco'],
      },
    });

    // O ERP mostra o cadastro do caixa juntado (a loja e o caixa do terminal), sem o id local.
    const det = await amb.http().get(`/api/pessoas/${existente}`).set(bearer());
    expect(det.status, JSON.stringify(det.body)).toBe(200);
    expect(det.body.cadastrosCaixa).toEqual([
      {
        motivo: 'mesclada_cpf',
        caixa: `Loja 2 - Bairro · Caixa ${String(p.numero).padStart(2, '0')}`,
        juntadoEm: expect.any(String),
      },
    ]);
    expect(JSON.stringify(det.body.cadastrosCaixa)).not.toContain(payload.pessoas_locais.id);

    const [rep] = await pushOk(p, [evento(p, 'pessoa.criada_no_caixa', payload as unknown as Payload)]);
    expect(rep).toMatchObject({
      status: 'aplicado',
      resultado: { pessoa_id_final: existente, mesclada: true, ja_existia: true },
    });
    expect(await aliasesDe(payload.pessoas_locais.id)).toHaveLength(1);
  });

  it('dois caixas com o mesmo CPF ao mesmo tempo: uma pessoa, uma criada e uma juntada', async () => {
    const [a, b] = await Promise.all([novoPonto(), novoPonto()]);
    const cpf = cpfTeste();
    const pa = comCpf(cpf, 'CLIENTE CAIXA A');
    const pb = comCpf(cpf, 'CLIENTE CAIXA B');
    const [ra, rb] = await Promise.all([criarNoCaixa(a!, pa), criarNoCaixa(b!, pb)]);
    expect([ra!.status, rb!.status]).toEqual(['aplicado', 'aplicado']);
    const pessoas = await pessoasDoDocumento(cpf);
    expect(pessoas).toHaveLength(1);
    const final = pessoas[0]!.id;
    expect(ra!.resultado!.pessoa_id_final).toBe(final);
    expect(rb!.resultado!.pessoa_id_final).toBe(final);
    expect([ra!.resultado!.mesclada, rb!.resultado!.mesclada].sort()).toEqual([false, true]);
    const juntado = ra!.resultado!.mesclada ? pa : pb;
    expect(await aliasesDe(juntado.pessoas_locais.id)).toMatchObject([{ pessoa_id: final }]);
  });

  it('o caixa contra o POST /pessoas ao mesmo tempo: sem deadlock, uma pessoa só', async () => {
    const p = await novoPonto();
    const cpf = cpfTeste();
    const payload = comCpf(cpf);
    const [r, erp] = await Promise.all([
      criarNoCaixa(p, payload),
      amb
        .http()
        .post('/api/pessoas')
        .set(bearer())
        .send({ nome: 'Cliente do Balcão', cpfCnpj: mascara(cpf), categorias: ['cliente'] }),
    ]);
    expect(r.status).toBe('aplicado');
    const pessoas = await pessoasDoDocumento(cpf);
    expect(pessoas).toHaveLength(1);
    expect(r.resultado!.pessoa_id_final).toBe(pessoas[0]!.id);
    if (erp.status === 201) {
      // O ERP gravou primeiro: o caixa juntou.
      expect(r.resultado).toMatchObject({ mesclada: true, pessoa_id_final: erp.body.id });
    } else {
      // O caixa gravou primeiro: o ERP recusa o CPF repetido, como sempre.
      expect(erp.status, JSON.stringify(erp.body)).toBe(409);
      expect(r.resultado).toMatchObject({ mesclada: false });
    }
  });

  it('o caixa contra o fornecedor rápido ao mesmo tempo: sem deadlock, uma pessoa com as duas categorias', async () => {
    const p = await novoPonto();
    const cpf = cpfTeste();
    const payload = comCpf(cpf);
    const [r, forn] = await Promise.all([
      criarNoCaixa(p, payload),
      amb
        .http()
        .post('/api/pessoas/fornecedor-rapido')
        .set(bearer())
        .send({ cpfCnpj: mascara(cpf), nome: 'Fornecedor Pessoa Física' }),
    ]);
    expect(r.status).toBe('aplicado');
    expect(forn.status, JSON.stringify(forn.body)).toBe(200);
    const pessoas = await pessoasDoDocumento(cpf);
    expect(pessoas).toHaveLength(1);
    expect(r.resultado!.pessoa_id_final).toBe(pessoas[0]!.id);
    expect(forn.body.pessoa.id).toBe(pessoas[0]!.id);
    expect([...(await filhas(pessoas[0]!.id)).categorias].sort()).toEqual(['cliente', 'fornecedor']);
  });

  it('23505 forçado: a gravação sem a leitura colide no uq_pessoas_cpf_cnpj, volta ao SAVEPOINT e junta', async () => {
    const p = await novoPonto();
    const cpf = cpfTeste();
    const existente = await pessoaDoErp({ nome: 'Cliente Antigo', cpfCnpj: cpf });
    const payload = comCpf(cpf);
    const g = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
      amb.servicos.tenancy.cx().transacao(async (tx, c) => {
        const terminal = (await carregarTerminalDoEvento(c, p.terminal))!;
        const ev = evento(p, 'pessoa.criada_no_caixa', payload as unknown as Payload);
        const ctx = {
          tx,
          c,
          evento: { ...ev, terminal_id: p.terminal } as unknown as EnvelopeEvento,
          terminal,
          versaoOrigem: 1,
        };
        const prep = await prepararPessoa(ctx, payload);
        // Como se outro escritor tivesse gravado o CPF depois da leitura: `viva` nulo.
        const r = await gravarPessoaCaixa(ctx, prep, null);
        // A transação continua de pé depois do 23505 (o SAVEPOINT desfez só o INSERT).
        const { rows } = await c.query<{ n: string }>(
          'select count(*)::text as n from pessoas where id = $1',
          [payload.pessoas_locais.id],
        );
        return { ...r, linhasDoIdLocal: Number(rows[0]!.n) };
      }),
    );
    expect(g).toMatchObject({ mesclada: true, pessoaId: existente, linhasDoIdLocal: 0 });
    expect(await aliasesDe(payload.pessoas_locais.id)).toEqual([
      { pessoa_id: existente, terminal_id: p.terminal, motivo: 'mesclada_cpf' },
    ]);
    expect(await pessoasDoDocumento(cpf)).toHaveLength(1);
  });
});

describe('CPF de uma pessoa excluída (D205, LGPD)', () => {
  it('cria uma pessoa nova sem alias; a auditoria só diz que havia uma excluída; o histórico dela não muda', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('REFRI EXCLUIDA B37');
    const cpf = cpfTeste();
    const antiga = await pessoaDoErp({ nome: 'Cliente que Pediu Exclusão', cpfCnpj: cpf });
    const vAntiga = venda(p, produto, antiga);
    expect((await pushOk(p, [evento(p, 'venda.finalizada', vAntiga)]))[0]).toMatchObject({
      status: 'aplicado',
    });
    const relatorio = async (clienteId: string) => {
      const r = await amb
        .http()
        .get('/api/relatorios/produtos-clientes')
        .query({ dataInicial: dia(-1), dataFinal: dia(1), clienteId })
        .set(bearer());
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (r.body.itens as Array<{ vendaId: string; clienteId: string }>).map((l) => [
        l.vendaId,
        l.clienteId,
      ]);
    };
    const antes = await relatorio(antiga);
    expect(antes).toEqual([[vAntiga.vendas.id, antiga]]);
    expect((await amb.http().delete(`/api/pessoas/${antiga}`).set(bearer())).status).toBe(204);

    const payload = comCpf(cpf, 'CLIENTE NOVO MESMO CPF');
    const r = await criarNoCaixa(p, payload);
    expect(r).toMatchObject({
      status: 'aplicado',
      resultado: { pessoa_id_final: payload.pessoas_locais.id, mesclada: false, motivo: 'criada' },
    });
    expect(await aliasesDe(payload.pessoas_locais.id)).toEqual([]);
    expect(await pessoa(payload.pessoas_locais.id)).toMatchObject({ cpf_cnpj: cpf });
    const [aud] = await auditoriasDe(payload.pessoas_locais.id);
    expect(aud).toMatchObject({ acao: 'criar', depois: { documento_de_pessoa_excluida: true } });
    expect(aud!.descricao).toContain('existia um cadastro excluído');
    // Nenhum dado da excluída na auditoria (nem o id, nem o nome).
    expect(JSON.stringify(aud)).not.toContain(antiga);
    expect(JSON.stringify(aud)).not.toContain('Pediu Exclusão');

    const vNova = venda(p, produto, payload.pessoas_locais.id);
    expect((await pushOk(p, [evento(p, 'venda.finalizada', vNova)]))[0]).toMatchObject({
      status: 'aplicado',
    });
    expect(await relatorio(antiga)).toEqual(antes);
    expect(await relatorio(payload.pessoas_locais.id)).toEqual([
      [vNova.vendas.id, payload.pessoas_locais.id],
    ]);
  });
});

describe('venda do cliente criado no caixa', () => {
  it('a venda retida pela pessoa é liberada pelo reprocessamento com o cliente definitivo (a junção)', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('CERVEJA RETIDA B37');
    const cpf = cpfTeste();
    const existente = await pessoaDoErp({ nome: 'Cliente Definitivo', cpfCnpj: cpf });
    const payload = comCpf(cpf);
    const evPessoa = evento(p, 'pessoa.criada_no_caixa', payload as unknown as Payload, { hashErrado: true });
    const v = venda(p, produto, payload.pessoas_locais.id);
    const evVenda = evento(p, 'venda.finalizada', v);
    const r = await pushOk(p, [evPessoa, evVenda]);
    expect(r.map((x) => x.status)).toEqual(['rejeitado', 'retido']);

    // ERP 12.5: o resumo legível, sem o CPF (o nome digitado só para quem gerencia terminais).
    const fila = await amb.http().get(`/api/terminais/${p.terminal}/eventos-erro`).set(bearer());
    expect(fila.status, JSON.stringify(fila.body)).toBe(200);
    const item = (fila.body.itens as Array<{ eventoId: string; id: string; resumo: string | null }>).find(
      (e) => e.eventoId === evPessoa.evento_id,
    )!;
    expect(item.resumo).toBe('Cadastro de cliente · CLIENTE DO CAIXA');
    expect(JSON.stringify(fila.body.itens.map((e: { resumo: string }) => e.resumo))).not.toContain(cpf);

    const rep = await amb.http().post(`/api/eventos-recebidos/${item.id}/reprocessar`).set(bearer()).send({});
    expect(rep.status, JSON.stringify(rep.body)).toBe(200);
    expect(rep.body).toMatchObject({ status: 'aplicado', dependentes: [{ status: 'aplicado' }] });
    const [gravada] = await consultar<{ cliente_id: string }>(
      emp.nomeBanco,
      'select cliente_id from vendas where id = $1',
      [v.vendas.id],
    );
    expect(gravada!.cliente_id).toBe(existente);
  });

  it('a venda do cliente criado no caixa (sem junção) fica ligada à pessoa com o id local', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('AGUA CLIENTE NOVO B37');
    const payload = comCpf(cpfTeste());
    const v = venda(p, produto, payload.pessoas_locais.id);
    const r = await pushOk(p, [
      evento(p, 'pessoa.criada_no_caixa', payload as unknown as Payload),
      evento(p, 'venda.finalizada', v),
    ]);
    expect(r.map((x) => x.status)).toEqual(['aplicado', 'aplicado']);
    const [gravada] = await consultar<{ cliente_id: string }>(
      emp.nomeBanco,
      'select cliente_id from vendas where id = $1',
      [v.vendas.id],
    );
    expect(gravada!.cliente_id).toBe(payload.pessoas_locais.id);
  });
});

describe('descida (SYNC 6)', () => {
  it('o alias desce no fluxo pessoas', async () => {
    const p = await novoPonto();
    const cpf = cpfTeste();
    const existente = await pessoaDoErp({ nome: 'Cliente do Alias', cpfCnpj: cpf });
    const payload = comCpf(cpf);
    expect((await criarNoCaixa(p, payload)).resultado).toMatchObject({ mesclada: true });
    const linhas: Array<{ tabela: string; linha: Record<string, unknown> }> = [];
    let cursor = 0;
    for (let i = 0; i < 100; i++) {
      const r = await amb
        .http()
        .get(`/sync/pull?fluxo=pessoas&desde=${cursor}&limite=2000`)
        .set(cabecalhos(p.token));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      respostaPullSchema.parse(r.body);
      linhas.push(...r.body.alteracoes);
      cursor = r.body.novo_cursor;
      if (!r.body.tem_mais) break;
    }
    const alias = linhas.filter(
      (a) => a.tabela === 'pessoas_aliases' && a.linha.alias_id === payload.pessoas_locais.id,
    );
    expect(alias).toHaveLength(1);
    expect(alias[0]!.linha).toMatchObject({ pessoa_id: existente, motivo: 'mesclada_cpf' });
  });
});
