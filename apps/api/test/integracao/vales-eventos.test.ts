/**
 * Vales na nuvem (Fase 3, F3-B41; SYNC 9.17, 10.2, 11.2, 14.4; MD 3.13.2; D212, D213; README da API › decisão 267),
 * pelo push real: a emissão avulsa, o resgate em dinheiro e o cancelamento (com o reenvio que não lança duas vezes); o
 * push concorrente com a reserva do caixa online no mesmo vale (a transação de teste trava a linha do vale como a
 * reserva do F3-B45 vai travar: o push espera, lê o saldo depois e ninguém trava ninguém) e dois pushes de terminais
 * diferentes ao mesmo tempo; o resgate que chega antes da emissão (dois alertas `VALE_DESCONHECIDO`, um fechado à mão,
 * e os dois lançados quando o vale chega), e a venda v3 paga com o vale desconhecido (a v2 não entra); o caixa
 * restaurado de um backup com a sequência dos vales atrasada (`VALE_CODIGO_DUPLICADO`, "Aplicar com novo código" e o
 * resgate retido liberado em seguida); o código de outra loja, de outro caixa e com o dígito errado recusados; o vale
 * cancelado usado (`VALE_INVALIDO_UTILIZADO`) e o saldo negativo (`VALE_SALDO_NEGATIVO`, com o saldo que o caixa via);
 * o resgate vencido de outra loja que chega antes da emissão (o alerta no caixa, na loja e no fuso de quem usou); a
 * numeração `vale` do caixa andando com a emissão; e, no fim, o saldo de todo vale igual à soma dos movimentos (com
 * vales próprios do teste, mais os dos outros quando rodam antes). Cada teste usa caixas e vales próprios: roda sozinho
 * (`-t`) e em qualquer ordem.
 *
 * O vale como pagamento (F3-B42; SYNC 10.4, 14.4; D212, D215; README da API › decisão 268): o uso parcial e o total
 * pela venda v3 (a reserva consumida, o reenvio sem baixa em dobro); o mesmo vale em dois caixas offline (saldo
 * negativo e o alerta com as duas vendas); a venda antes do vale (um `VALE_DESCONHECIDO` por pagamento, lançado quando o
 * vale chega; a cancelada antes, não); o pagamento num `vale.utilizado` forjado recusado; a v1 e a v2 que não baixam,
 * também pelo "Aplicar com novo número"; o cancelamento no caixa que devolve ao vale uma vez só (o vale em dinheiro e o
 * `vale_restituido` fora do vale recusados); a forma B que libera as reservas; e o cancelamento pelo ERP da venda mista
 * e da paga só com vale (a prévia, a forma, a auditoria), com o do caixa depois sem devolver de novo. Da revisão: o
 * critério único do pagamento que baixa o vale (a v3 recusa o vale sem `vale_id` e o `vale_id` em outra forma; o
 * gravado fora dele não baixa nem sai em dinheiro), cada recusa do `transferido_de_id`, o `VALE_INVALIDO_UTILIZADO` da
 * venda, a reserva `expirada` consumida, a v1/v2 cancelada no caixa e na prévia do ERP, e o ERP com o vale desconhecido.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CONTRATOS_EVENTOS, jcs, montarCodigoVale, respostaPushSchema, type Ativar } from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { versoesSchemaAceitas } from '../../src/sync/eventos.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
/** Um resumo da conferência no formato aceito (vetor de `vale.codigo.vetores.json`). */
const RESUMO = 'pbkdf2-sha256$100000$AAECAwQFBgcICQoLDA0ODw$ikJeRxkRQc7UOPfs4DsxnbzhKgJRKFj4QIXFxhkGzJY';

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let loja2: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let un: string;

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const bearer = () => ({ Authorization: `Bearer ${tokenAdmin}` });
const agora = () => new Date().toISOString();
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const daquiDias = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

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
  lojaCodigo: number;
  caixa: string;
  numero: number;
  terminal: string;
  token: string;
  seq: number;
  venda: number;
  vale: number;
  sessao: string;
}

let numeroCaixa = 0;

const linhaDoPonto = (p: Ponto) => ({
  loja_id: p.loja,
  caixa_id: p.caixa,
  numero_caixa: p.numero,
  terminal_id: p.terminal,
});

/** Envelope do contrato na `versao` dada; as dependências a nuvem recalcula do payload (SYNC 8.5). */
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
    ocorrido_em: agora(),
    relogio_confiavel: true,
    usuario_id: operador,
    contexto: { loja_id: p.loja, caixa_id: p.caixa, numero_caixa: p.numero, versao_app: '1.0.0' },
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

/** Um caixa com o terminal ativado pelo `/sync/ativar` real e a sessão aberta (há 5 h). */
async function novoPonto(lojaDoPonto = loja, lojaCodigo = 1): Promise<Ponto> {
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
    lojaCodigo,
    caixa,
    numero,
    terminal: r.body.terminal_id,
    token: r.body.token,
    seq: 0,
    venda: 0,
    vale: 0,
    sessao: uuidv7(),
  };
  const [aberto] = await pushOk(p, [
    evento(p, 'caixa.aberto', {
      sessoes_caixa: {
        id: p.sessao,
        ...linhaDoPonto(p),
        operador_id: operador,
        status: 'aberta',
        dia_operacional: '2026-12-24',
        aberta_em: horasAtras(5),
        fundo_troco: '0.00',
      },
      movimentos_caixa: [],
    }),
  ]);
  expect(aberto, JSON.stringify(aberto)).toMatchObject({ status: 'aplicado' });
  return p;
}

/** `vale.emitido` de `valor` com o próximo código do caixa (ou o `codigo` dado: o caixa restaurado). */
function emissao(p: Ponto, valor: string, opcoes: { codigo?: string; id?: string; validade?: string } = {}) {
  const id = opcoes.id ?? uuidv7();
  const emitidoEm = horasAtras(2);
  return {
    vales: [
      {
        id,
        codigo: opcoes.codigo ?? montarCodigoVale(p.lojaCodigo, p.numero, ++p.vale),
        tipo: 'vale_compra',
        pessoa_id: null,
        loja_emissao_id: p.loja,
        terminal_emissao_id: p.terminal,
        valor_original: valor,
        saldo: valor,
        validade: opcoes.validade ?? daquiDias(90),
        status: 'ativo',
        origem_tipo: 'manual',
        origem_id: null,
        conferencia_hash: RESUMO,
        emitido_em: emitidoEm,
        emitido_por_id: operador,
      },
    ],
    movimentos_vale: [
      {
        id: uuidv7(),
        vale_id: id,
        tipo: 'emissao',
        valor,
        venda_id: null,
        pagamento_venda_id: null,
        troca_id: null,
        terminal_id: p.terminal,
        usuario_id: operador,
        ocorrido_em: emitidoEm,
      },
    ],
  };
}

/** `vale.utilizado`: o resgate de `valor` em dinheiro do vale, com a saída `devolucao_troca` da gaveta. */
function resgate(p: Ponto, valeId: string, valor: string, saldoLocal = valor) {
  const ocorridoEm = horasAtras(1);
  return {
    movimentos_vale: [
      {
        id: uuidv7(),
        vale_id: valeId,
        tipo: 'utilizacao',
        valor: `-${valor}`,
        venda_id: null,
        pagamento_venda_id: null,
        troca_id: null,
        terminal_id: p.terminal,
        usuario_id: operador,
        ocorrido_em: ocorridoEm,
      },
    ],
    movimentos_caixa: [
      {
        id: uuidv7(),
        sessao_caixa_id: p.sessao,
        ...linhaDoPonto(p),
        tipo: 'devolucao_troca',
        forma_pagamento_id: null,
        valor,
        operador_id: operador,
        quem_retira_usuario_id: null,
        quem_retira_nome: null,
        observacao: 'Resgate do vale',
        inf_adicionais: null,
        ocorrido_em: ocorridoEm,
        autorizado_por_id: operador,
        troca_id: null,
      },
    ],
    saldo_local_antes: saldoLocal,
  };
}

/** `vale.cancelado` do vale com `saldoLocal` (o movimento de −saldo; sem movimento com o saldo zerado). */
function cancelamento(p: Ponto, valeId: string, saldoLocal: string) {
  const em = horasAtras(1.5);
  return {
    vales: {
      id: valeId,
      status: 'cancelado',
      cancelado_em: em,
      cancelado_por_id: operador,
      motivo_cancelamento: 'Emitido com o valor errado',
    },
    movimentos_vale:
      Number(saldoLocal) === 0
        ? []
        : [
            {
              id: uuidv7(),
              vale_id: valeId,
              tipo: 'cancelamento',
              valor: (-Number(saldoLocal)).toFixed(2),
              venda_id: null,
              pagamento_venda_id: null,
              troca_id: null,
              terminal_id: p.terminal,
              usuario_id: operador,
              ocorrido_em: em,
            },
          ],
    saldo_local_antes: saldoLocal,
  };
}

/** Uma venda finalizada de 1 unidade paga com o vale (o pagamento com `vale_id`). */
function vendaComVale(p: Ponto, produto: string, valeId: string, valor: string) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(0.5);
  return {
    vendas: {
      id,
      numero,
      numero_exibicao: `L01-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
      ...linhaDoPonto(p),
      sessao_caixa_id: p.sessao,
      tipo: 'pdv',
      status: 'finalizada',
      dia_operacional: '2026-12-24',
      operador_id: operador,
      cliente_id: null,
      subtotal_bruto: valor,
      total: valor,
      iniciada_em: finalizada,
      finalizada_em: finalizada,
    },
    itens_venda: [
      {
        id: uuidv7(),
        venda_id: id,
        sequencia: 1,
        produto_id: produto,
        descricao: 'PRODUTO DO VALE',
        unidade: 'UN',
        quantidade: '1.000',
        preco_tabela: `${valor}00`,
        preco_unitario: `${valor}00`,
        valor_bruto: valor,
        valor_liquido: valor,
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
        descricao_forma: 'Vale',
        meio_pagamento_fiscal: '99',
        tipo_forma: 'vale',
        valor,
        lanca_quitada: true,
        vale_id: valeId,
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
    .send({ unidadeId: un, precoVenda: '10', precoCusto: '2', nome });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

async function vale(id: string) {
  const [v] = await consultar<{
    codigo: string;
    saldo: string;
    status: string;
    conferencia_hash: string | null;
    cancelado_em: Date | null;
  }>(
    emp.nomeBanco,
    'select codigo, saldo::text, status, conferencia_hash, cancelado_em from vales where id = $1',
    [id],
  );
  return v;
}

const movimentos = (valeId: string) =>
  consultar<{
    id: string;
    tipo: string;
    valor: string;
    pagamento_venda_id: string | null;
    evento_id: string | null;
  }>(
    emp.nomeBanco,
    'select id, tipo, valor::text, pagamento_venda_id, evento_id from movimentos_vale where vale_id = $1 order by ocorrido_em, id',
    [valeId],
  );

const alertasDoVale = (tipo: string, valeId: string) =>
  consultar<{
    chave_deduplicacao: string;
    severidade: string;
    resolvido_em: Date | null;
    resolucao: string | null;
    dados: Record<string, unknown>;
  }>(
    emp.nomeBanco,
    `select chave_deduplicacao, severidade, resolvido_em, resolucao, dados from alertas
      where tipo = $1 and dados ->> 'vale_id' = $2 order by criado_em, chave_deduplicacao`,
    [tipo, valeId],
  );

const statusDoEvento = async (eventoId: string) =>
  (
    await consultar<{ id: string; status: string; erro_codigo: string | null; resultado: Payload | null }>(
      emp.nomeBanco,
      'select id, status, erro_codigo, resultado from eventos_recebidos where evento_id = $1',
      [eventoId],
    )
  )[0]!;

/** `numeracoes.ultimo_numero` do tipo `vale` do caixa (null sem a linha). */
const numeracaoVale = async (caixa: string) =>
  (
    await consultar<{ ultimo_numero: string }>(
      emp.nomeBanco,
      "select ultimo_numero::text from numeracoes where tipo = 'vale' and caixa_id = $1 and excluido_em is null",
      [caixa],
    )
  )[0]?.ultimo_numero ?? null;

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
  // O caixa 00 da loja (o das vendas e dos vales do ERP; a loja criada pelo ERP já nasce com ele).
  await consultar(
    emp.nomeBanco,
    `insert into caixas (loja_id, numero, descricao, sistema)
     select $1, 0, 'ERP', true where not exists (select 1 from caixas where loja_id = $1 and numero = 0)`,
    [loja],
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

describe('vales avulsos pelo push (F3-B41; SYNC 9.17)', () => {
  it('os vale.* entram em versoes_schema na v1 desde o F3-B53 (release R4)', () => {
    const anunciadas = versoesSchemaAceitas();
    for (const tipo of ['vale.emitido', 'vale.utilizado', 'vale.cancelado']) {
      expect(anunciadas[tipo]).toEqual([1]);
    }
  });

  it('migração 0033: o índice parcial dos pagamentos com vale (a busca das utilizações pendentes)', async () => {
    const [ix] = await consultar<{ indexdef: string }>(
      emp.nomeBanco,
      "select indexdef from pg_indexes where indexname = 'ix_pagamentos_venda_vale_id'",
    );
    expect(ix!.indexdef).toMatch(
      /ON public\.pagamentos_venda USING btree \(vale_id\) WHERE \(vale_id IS NOT NULL\)/,
    );
  });

  it('emissão avulsa: o vale e o movimento, saldo pela soma; o reenvio não lança de novo', async () => {
    const p = await novoPonto();
    const e = emissao(p, '25.00');
    const valeId = e.vales[0]!.id;
    const [r] = await pushOk(p, [evento(p, 'vale.emitido', e)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { vale_id: valeId, codigo_vale: e.vales[0]!.codigo, saldo: '25.00', status: 'ativo' },
    });
    expect(await vale(valeId)).toMatchObject({ saldo: '25.00', status: 'ativo', conferencia_hash: RESUMO });
    expect(await movimentos(valeId)).toMatchObject([{ tipo: 'emissao', valor: '25.00' }]);
    // MD 3.1.4: o sequencial do código move a numeração `vale` do caixa (a base da ativação seguinte).
    expect(await numeracaoVale(p.caixa)).toBe('1');
    const [aud] = await consultar<{ acao: string; descricao: string }>(
      emp.nomeBanco,
      "select acao, descricao from auditoria where entidade = 'vales' and registro_id = $1",
      [valeId],
    );
    expect(aud).toMatchObject({ acao: 'emitir' });
    // O PDV gerou o evento de novo (outro evento_id, mesmo conteúdo): sem efeito.
    const [de_novo] = await pushOk(p, [evento(p, 'vale.emitido', e)]);
    expect(de_novo).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(await movimentos(valeId)).toHaveLength(1);
    // Mesmo id com outro valor: divergente.
    const outro = structuredClone(e);
    outro.vales[0]!.valor_original = '30.00';
    outro.vales[0]!.saldo = '30.00';
    outro.movimentos_vale[0]!.valor = '30.00';
    const [divergente] = await pushOk(p, [evento(p, 'vale.emitido', outro)]);
    expect(divergente).toMatchObject({ status: 'rejeitado', erro: { codigo: 'AGREGADO_DIVERGENTE' } });
    // Decisão 212: o código muito acima da margem (100.000) entra, mas não leva a numeração junto; dentro dela, leva.
    const longe = emissao(p, '5.00', { codigo: montarCodigoVale(1, p.numero, 200_001) });
    const perto = emissao(p, '5.00', { codigo: montarCodigoVale(1, p.numero, 9) });
    const [rLonge, rPerto] = await pushOk(p, [
      evento(p, 'vale.emitido', longe),
      evento(p, 'vale.emitido', perto),
    ]);
    expect([rLonge!.status, rPerto!.status]).toEqual(['aplicado', 'aplicado']);
    expect(await numeracaoVale(p.caixa)).toBe('9');
  });

  it('resgate em dinheiro: o saldo zera e o vale fica utilizado; o reenvio não debita duas vezes', async () => {
    const p = await novoPonto();
    const e = emissao(p, '40.00');
    const valeId = e.vales[0]!.id;
    const r1 = resgate(p, valeId, '15.00', '40.00');
    const r2 = resgate(p, valeId, '25.00', '25.00');
    const res = await pushOk(p, [
      evento(p, 'vale.emitido', e),
      evento(p, 'vale.utilizado', r1),
      evento(p, 'vale.utilizado', r2),
    ]);
    expect(res.map((x) => x.status)).toEqual(['aplicado', 'aplicado', 'aplicado']);
    expect(res[1]!.resultado).toMatchObject({ saldo: '25.00', saldo_nuvem_antes: '40.00', status: 'ativo' });
    expect(res[2]!.resultado).toMatchObject({ saldo: '0.00', status: 'utilizado' });
    expect(await vale(valeId)).toMatchObject({ saldo: '0.00', status: 'utilizado' });
    const [gaveta] = await consultar<{ n: string }>(
      emp.nomeBanco,
      "select count(*)::text as n from movimentos_caixa where sessao_caixa_id = $1 and tipo = 'devolucao_troca'",
      [p.sessao],
    );
    expect(gaveta!.n).toBe('2');
    const [repetido] = await pushOk(p, [evento(p, 'vale.utilizado', r2)]);
    expect(repetido).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(await vale(valeId)).toMatchObject({ saldo: '0.00' });
    expect(await movimentos(valeId)).toHaveLength(3);
  });

  it('cancelamento: só o terminal que emitiu; o vale cancelado usado em outro caixa abre os alertas', async () => {
    const p = await novoPonto();
    const outro = await novoPonto();
    const e = emissao(p, '20.00');
    const valeId = e.vales[0]!.id;
    await pushOk(p, [evento(p, 'vale.emitido', e)]);
    // De outro terminal: recusado.
    const [deOutro] = await pushOk(outro, [
      evento(outro, 'vale.cancelado', cancelamento(outro, valeId, '20.00')),
    ]);
    expect(deOutro).toMatchObject({ status: 'rejeitado', erro: { codigo: 'ESCOPO_INVALIDO' } });
    const c = cancelamento(p, valeId, '20.00');
    const [cancelado] = await pushOk(p, [evento(p, 'vale.cancelado', c)]);
    expect(cancelado).toMatchObject({
      status: 'aplicado',
      resultado: { saldo: '0.00', status: 'cancelado' },
    });
    expect(await vale(valeId)).toMatchObject({ saldo: '0.00', status: 'cancelado' });
    const [repetido] = await pushOk(p, [evento(p, 'vale.cancelado', c)]);
    expect(repetido).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    // Um terceiro caixa, offline, resgatou o vale depois do cancelamento: o fato fica, com os dois alertas críticos.
    // (O `outro` não serve: o cancelamento recusado dele retém os eventos seguintes do mesmo vale, SYNC 8.5.)
    const terceiro = await novoPonto();
    const usoTerceiro = resgate(terceiro, valeId, '20.00');
    const [usado] = await pushOk(terceiro, [evento(terceiro, 'vale.utilizado', usoTerceiro)]);
    expect(usado).toMatchObject({ status: 'aplicado', resultado: { saldo: '-20.00', status: 'cancelado' } });
    const invalidos = await alertasDoVale('VALE_INVALIDO_UTILIZADO', valeId);
    expect(invalidos).toMatchObject([{ severidade: 'critico', dados: { motivo: 'cancelado' } }]);
    const negativos = await alertasDoVale('VALE_SALDO_NEGATIVO', valeId);
    expect(negativos).toMatchObject([
      {
        severidade: 'critico',
        resolvido_em: null,
        dados: {
          saldo: '-20.00',
          utilizacoes: [{ valor: '-20.00' }],
          // O saldo que o caixa offline via (SYNC 9.17) ao lado do da nuvem, para o painel mostrar a diferença.
          ultimo_movimento: {
            movimento_vale_id: usoTerceiro.movimentos_vale[0]!.id,
            tipo: 'utilizacao',
            terminal_id: terceiro.terminal,
            saldo_local_antes: '20.00',
            saldo_nuvem_antes: '0.00',
          },
        },
      },
    ]);
  });

  it('o vale vencido usado abre o VALE_INVALIDO_UTILIZADO pela data da loja', async () => {
    const p = await novoPonto();
    const e = emissao(p, '10.00', { validade: daquiDias(-3) });
    const valeId = e.vales[0]!.id;
    const res = await pushOk(p, [
      evento(p, 'vale.emitido', e),
      evento(p, 'vale.utilizado', resgate(p, valeId, '10.00')),
    ]);
    expect(res.map((x) => x.status)).toEqual(['aplicado', 'aplicado']);
    expect(await alertasDoVale('VALE_INVALIDO_UTILIZADO', valeId)).toMatchObject([
      { dados: { motivo: 'vencido' } },
    ]);
    expect(await vale(valeId)).toMatchObject({ saldo: '0.00', status: 'utilizado' });
  });

  it('push × reserva no mesmo vale: o push espera a trava da linha, lê o saldo depois e ninguém trava ninguém', async () => {
    const p = await novoPonto();
    const e = emissao(p, '25.00');
    const valeId = e.vales[0]!.id;
    await pushOk(p, [evento(p, 'vale.emitido', e)]);
    // A reserva do caixa online (14.4, F3-B45) na mesma ordem: a linha do vale `for update` e a reserva gravada, sem a
    // trava 7300001. Aqui ela também grava um ajuste de −5 no vale e muda a própria linha do vale (o saldo, como o
    // recálculo faria), para provar que o push lê o vale depois dela: só a trava da linha dá `saldo_nuvem_antes` 20,00
    // (uma leitura sem a trava veria os 25,00 de antes, e o INSERT do movimento esperaria do mesmo jeito pela FK). O
    // UPDATE do vale vai sem os triggers (`session_replication_role`): o `fn_versao` dele pegaria a 7300001, e o push
    // ficaria esperando antes do `aplicar`, sem chegar a disputar a linha.
    const c = await conectar(emp.nomeBanco);
    let terminou = false;
    try {
      await c.query('begin');
      await c.query('select id, saldo from vales where id = $1 for update', [valeId]);
      await c.query(
        `insert into reservas_vale (vale_id, terminal_id, venda_id, pagamento_venda_id, valor, expira_em)
         values ($1, $2, $3, $4, '10.00', now() + interval '10 minutes')`,
        [valeId, p.terminal, uuidv7(), uuidv7()],
      );
      await c.query(
        `insert into movimentos_vale (vale_id, tipo, valor, terminal_id, usuario_id, ocorrido_em)
         values ($1, 'ajuste', '-5.00', $2, $3, now())`,
        [valeId, p.terminal, operador],
      );
      await c.query('set local session_replication_role = replica');
      await c.query("update vales set saldo = '20.00', atualizado_em = now() where id = $1", [valeId]);
      await c.query('set local session_replication_role = origin');
      const push = pushOk(p, [evento(p, 'vale.utilizado', resgate(p, valeId, '25.00'))]).then((r) => {
        terminou = true;
        return r;
      });
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(terminou).toBe(false);
      await c.query('commit');
      const [r] = await push;
      expect(r, JSON.stringify(r)).toMatchObject({
        status: 'aplicado',
        resultado: { saldo: '-5.00', saldo_nuvem_antes: '20.00', saldo_local_antes: '25.00' },
      });
    } finally {
      await c.end();
    }
    expect(await vale(valeId)).toMatchObject({ saldo: '-5.00', status: 'utilizado' });
    expect(await alertasDoVale('VALE_SALDO_NEGATIVO', valeId)).toHaveLength(1);
  });

  it('dois pushes de terminais diferentes ao mesmo tempo no mesmo vale: os dois entram, saldo pela soma', async () => {
    // Cobre a soma comutativa com os dois `aplicar` em fila pela 7300001 (que serializa a empresa no push), não a trava
    // da linha do vale: essa é a do teste push × reserva, a única concorrência que não passa pela 7300001.
    const p1 = await novoPonto();
    const p2 = await novoPonto();
    const e = emissao(p1, '30.00');
    const valeId = e.vales[0]!.id;
    await pushOk(p1, [evento(p1, 'vale.emitido', e)]);
    const [a, b] = await Promise.all([
      pushOk(p1, [evento(p1, 'vale.utilizado', resgate(p1, valeId, '20.00', '30.00'))]),
      pushOk(p2, [evento(p2, 'vale.utilizado', resgate(p2, valeId, '20.00', '30.00'))]),
    ]);
    expect([a![0]!.status, b![0]!.status]).toEqual(['aplicado', 'aplicado']);
    expect(await vale(valeId)).toMatchObject({ saldo: '-10.00', status: 'utilizado' });
    expect(await alertasDoVale('VALE_SALDO_NEGATIVO', valeId)).toMatchObject([
      { dados: { saldo: '-10.00' } },
    ]);
  });

  it('resgate antes da emissão: um alerta por resgate; o vale chega e lança os dois, também o fechado à mão', async () => {
    const emissor = await novoPonto();
    const p = await novoPonto();
    const e = emissao(emissor, '50.00');
    const valeId = e.vales[0]!.id;
    const r1 = resgate(p, valeId, '10.00', '50.00');
    const r2 = resgate(p, valeId, '15.00', '40.00');
    const res = await pushOk(p, [evento(p, 'vale.utilizado', r1), evento(p, 'vale.utilizado', r2)]);
    expect(res).toMatchObject([
      { status: 'aplicado', resultado: { pendente: true, alertas: ['VALE_DESCONHECIDO'] } },
      { status: 'aplicado', resultado: { pendente: true, alertas: ['VALE_DESCONHECIDO'] } },
    ]);
    expect(await vale(valeId)).toBeUndefined();
    const abertos = await alertasDoVale('VALE_DESCONHECIDO', valeId);
    expect(abertos.map((a) => a.chave_deduplicacao).sort()).toEqual(
      [r1, r2].map((r) => `vale_desconhecido:${r.movimentos_vale[0]!.id}`).sort(),
    );
    expect(abertos[0]).toMatchObject({
      severidade: 'aviso',
      dados: { origem: 'resgate', terminal_id: p.terminal },
    });
    // O dinheiro saiu da gaveta: os dois movimentos de caixa estão gravados.
    const [gaveta] = await consultar<{ n: string }>(
      emp.nomeBanco,
      "select count(*)::text as n from movimentos_caixa where sessao_caixa_id = $1 and tipo = 'devolucao_troca'",
      [p.sessao],
    );
    expect(gaveta!.n).toBe('2');
    // O reenvio do resgate antes do vale não abre outro alerta.
    const [repetido] = await pushOk(p, [evento(p, 'vale.utilizado', r1)]);
    expect(repetido).toMatchObject({ status: 'aplicado', resultado: { pendente: true, ja_existia: true } });
    // O supervisor fecha um à mão antes de o vale chegar.
    await consultar(
      emp.nomeBanco,
      "update alertas set resolvido_em = now(), resolucao = 'Ciente' where chave_deduplicacao = $1",
      [`vale_desconhecido:${r1.movimentos_vale[0]!.id}`],
    );
    const [emitido] = await pushOk(emissor, [evento(emissor, 'vale.emitido', e)]);
    expect(emitido).toMatchObject({
      status: 'aplicado',
      resultado: { saldo: '25.00', status: 'ativo', utilizacoes_pendentes: 2 },
    });
    expect((await movimentos(valeId)).map((m) => [m.tipo, m.valor, m.id])).toEqual([
      ['emissao', '50.00', e.movimentos_vale[0]!.id],
      ['utilizacao', '-10.00', r1.movimentos_vale[0]!.id],
      ['utilizacao', '-15.00', r2.movimentos_vale[0]!.id],
    ]);
    const depois = await alertasDoVale('VALE_DESCONHECIDO', valeId);
    expect(depois.every((a) => a.resolvido_em !== null)).toBe(true);
    expect(depois.map((a) => a.resolucao).sort()).toEqual(
      ['Ciente', 'Vale recebido: a utilização foi lançada no saldo.'].sort(),
    );
    // O resgate reenviado depois do vale: já lançado, sem débito em dobro.
    const [tardio] = await pushOk(p, [evento(p, 'vale.utilizado', r2)]);
    expect(tardio).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(await vale(valeId)).toMatchObject({ saldo: '25.00' });
  });

  it('resgate vencido em outra loja, antes da emissão: o alerta é do caixa, da loja e da data de quem usou', async () => {
    // Duas lojas em fusos que nunca estão no mesmo dia (26 h de diferença): o vale vence no fim do dia da emissora, que
    // ainda é "hoje" lá e já é "amanhã" na loja de quem usou. Só a data da loja de quem usou acha o vencido.
    const lojaEmissora = await criarLoja(emp.nomeBanco, 3, 'Loja 3 - Oeste');
    const lojaDoUso = await criarLoja(emp.nomeBanco, 4, 'Loja 4 - Leste');
    await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'Etc/GMT+12' where id = $1", [
      lojaEmissora,
    ]);
    await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'Etc/GMT-14' where id = $1", [lojaDoUso]);
    const emissor = await novoPonto(lojaEmissora, 3);
    const p = await novoPonto(lojaDoUso, 4);
    const valeId = uuidv7();
    const r = resgate(p, valeId, '10.00');
    const usadoEm = new Date(r.movimentos_vale[0]!.ocorrido_em).getTime();
    const validade = new Date(usadoEm - 12 * 3_600_000).toISOString().slice(0, 10);
    const e = emissao(emissor, '10.00', { id: valeId, validade });
    const uso = evento(p, 'vale.utilizado', r);
    const [pendente] = await pushOk(p, [uso]);
    expect(pendente).toMatchObject({ status: 'aplicado', resultado: { pendente: true } });
    const [emitido] = await pushOk(emissor, [evento(emissor, 'vale.emitido', e)]);
    expect(emitido).toMatchObject({
      status: 'aplicado',
      resultado: { utilizacoes_pendentes: 1, alertas: ['VALE_INVALIDO_UTILIZADO'] },
    });
    const invalidos = await consultar<{ titulo: string; loja_id: string; dados: Payload }>(
      emp.nomeBanco,
      `select titulo, loja_id, dados from alertas where tipo = 'VALE_INVALIDO_UTILIZADO' and dados ->> 'vale_id' = $1`,
      [valeId],
    );
    expect(invalidos).toHaveLength(1);
    expect(invalidos[0]!.titulo).toBe(
      `Vale ${e.vales[0]!.codigo} vencido usado no caixa ${String(p.numero).padStart(2, '0')}`,
    );
    expect(invalidos[0]!.loja_id).toBe(lojaDoUso);
    expect(invalidos[0]!.dados).toMatchObject({
      motivo: 'vencido',
      terminal_id: p.terminal,
      evento_id: uso.evento_id,
      movimento_vale_id: r.movimentos_vale[0]!.id,
    });
  });

  it('a venda v3 paga com o vale desconhecido entra quando o vale chega; a v2 e a cancelada não', async () => {
    const emissor = await novoPonto();
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO PAGO COM VALE');
    const e = emissao(emissor, '30.00');
    const valeId = e.vales[0]!.id;
    const v3 = vendaComVale(p, produto, valeId, '12.00');
    const v2 = vendaComVale(p, produto, valeId, '7.00');
    // Outra v3 paga com o mesmo vale, cancelada no caixa antes de o vale chegar (o vale restituído ao cliente).
    const cancelada = vendaComVale(p, produto, valeId, '4.00');
    const res = await pushOk(p, [
      evento(p, 'venda.finalizada', v3, 3),
      evento(p, 'venda.finalizada', v2, 2),
      evento(p, 'venda.finalizada', cancelada, 3),
      evento(p, 'venda.cancelada', {
        vendas: {
          id: cancelada.vendas.id,
          status: 'cancelada',
          cancelada_em: agora(),
          cancelada_por_id: operador,
          cancelamento_autorizado_por_id: operador,
          motivo_cancelamento: 'Cliente desistiu da compra depois de pagar',
          cancelamento_origem: 'pdv',
        },
        sessao_caixa_cancelamento_id: p.sessao,
        pagamentos_venda: [
          { id: cancelada.pagamentos_venda[0]!.id, status: 'estornado', estorno: 'vale_restituido' },
        ],
        movimentos_caixa: [],
      }),
    ]);
    expect(
      res.map((x) => x.status),
      JSON.stringify(res),
    ).toEqual(['aplicado', 'aplicado', 'aplicado', 'aplicado']);
    const [emitido] = await pushOk(emissor, [evento(emissor, 'vale.emitido', e)]);
    expect(emitido).toMatchObject({
      status: 'aplicado',
      resultado: { saldo: '18.00', utilizacoes_pendentes: 1 },
    });
    expect((await movimentos(valeId)).filter((m) => m.tipo === 'utilizacao')).toMatchObject([
      { valor: '-12.00', pagamento_venda_id: v3.pagamentos_venda[0]!.id },
    ]);
  });

  it('caixa restaurado de um backup: VALE_CODIGO_DUPLICADO, "Aplicar com novo código" e o resgate liberado', async () => {
    const p = await novoPonto();
    const primeiro = emissao(p, '20.00');
    await pushOk(p, [evento(p, 'vale.emitido', primeiro)]);
    // O backup de antes do primeiro vale: o caixa emite outro vale com o mesmo código, e o resgate dele.
    const repetido = emissao(p, '35.00', { codigo: primeiro.vales[0]!.codigo });
    const valeId = repetido.vales[0]!.id;
    const ev = evento(p, 'vale.emitido', repetido);
    const resg = evento(p, 'vale.utilizado', resgate(p, valeId, '5.00', '35.00'));
    const res = await pushOk(p, [ev, resg]);
    expect(res).toMatchObject([
      { status: 'rejeitado', erro: { codigo: 'VALE_CODIGO_DUPLICADO' } },
      { status: 'retido' },
    ]);
    // O Reprocessar comum continua no mesmo erro.
    const linha = await statusDoEvento(ev.evento_id);
    const reproc = await amb
      .http()
      .post(`/api/eventos-recebidos/${linha.id}/reprocessar`)
      .set(bearer())
      .send({});
    expect(reproc.body).toMatchObject({ status: 'erro', erroCodigo: 'VALE_CODIGO_DUPLICADO' });
    // "Aplicar com novo número" não vale aqui; "Aplicar com novo código", sim.
    const numero = await amb
      .http()
      .post(`/api/eventos-recebidos/${linha.id}/aplicar-novo-numero`)
      .set(bearer());
    expect(numero.status).toBe(422);
    // O próximo sequencial do caixa 00 já tem vale (um vale do ERP gravado por outro caminho): a ação pula para o
    // seguinte, sem bater no `uq_vales_codigo`.
    await consultar(
      emp.nomeBanco,
      `insert into vales (codigo, tipo, loja_emissao_id, valor_original, saldo, validade, status, origem_tipo,
                          emitido_em, emitido_por_id)
       values ($1, 'vale_compra', $2, '1.00', '0.00', current_date + 30, 'utilizado', 'manual', now(), $3)`,
      [montarCodigoVale(1, 0, 1), loja, operador],
    );
    const r = await amb.http().post(`/api/eventos-recebidos/${linha.id}/aplicar-novo-codigo`).set(bearer());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const novo = montarCodigoVale(1, 0, 2);
    expect(r.body).toMatchObject({
      status: 'aplicado',
      codigoVale: { original: primeiro.vales[0]!.codigo, novo },
      dependentes: [{ eventoId: resg.evento_id, status: 'aplicado' }],
    });
    expect(await vale(valeId)).toMatchObject({ codigo: novo, conferencia_hash: null, saldo: '30.00' });
    expect((await statusDoEvento(ev.evento_id)).resultado).toMatchObject({
      codigo_vale: novo,
      codigo_vale_original: primeiro.vales[0]!.codigo,
    });
    const [aud] = await consultar<{ descricao: string; depois: Payload }>(
      emp.nomeBanco,
      `select descricao, depois from auditoria
        where acao = 'evento_reprocessado' and registro_id = $1 order by ocorrido_em desc limit 1`,
      [linha.id],
    );
    expect(aud!.depois).toMatchObject({
      modo: 'novo_codigo',
      codigo_vale_original: primeiro.vales[0]!.codigo,
      codigo_vale_novo: novo,
    });
    expect(aud!.descricao).toContain('entregue o código novo ao cliente');
    // A numeração do caixa 00 avançou até o código usado (o 1, já ocupado, ficou para trás); o próximo pega o seguinte.
    const [n] = await consultar<{ ultimo_numero: string }>(
      emp.nomeBanco,
      `select n.ultimo_numero::text from numeracoes n join caixas c on c.id = n.caixa_id
        where n.tipo = 'vale' and c.loja_id = $1 and c.numero = 0`,
      [loja],
    );
    expect(n!.ultimo_numero).toBe('2');
    // O reenvio do evento renumerado (o caixa ainda com o código antigo) não diverge.
    const [reenvio] = await pushOk(p, [evento(p, 'vale.emitido', repetido)]);
    expect(reenvio).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true, codigo_vale: novo } });
  });

  it('código de outra loja, de outro caixa ou com o dígito errado: PAYLOAD_INVALIDO', async () => {
    const p = await novoPonto();
    const outraLoja = emissao(p, '5.00', { codigo: montarCodigoVale(2, p.numero, 1) });
    const outroCaixa = emissao(p, '5.00', { codigo: montarCodigoVale(1, p.numero + 1, 1) });
    const certo = montarCodigoVale(1, p.numero, 7);
    const digito = emissao(p, '5.00', {
      codigo: `${certo.slice(0, 13)}${(Number(certo[13]) + 1) % 10}`,
    });
    const deOutraLoja = evento(p, 'vale.emitido', outraLoja);
    const res = await pushOk(p, [
      deOutraLoja,
      evento(p, 'vale.emitido', outroCaixa),
      evento(p, 'vale.emitido', digito),
    ]);
    expect(res.map((x) => x.erro?.codigo)).toEqual([
      'PAYLOAD_INVALIDO',
      'PAYLOAD_INVALIDO',
      'PAYLOAD_INVALIDO',
    ]);
    // "Aplicar com novo código" só serve ao `VALE_CODIGO_DUPLICADO`: num evento com outro erro, 422.
    const linha = await statusDoEvento(deOutraLoja.evento_id);
    const acao = await amb
      .http()
      .post(`/api/eventos-recebidos/${linha.id}/aplicar-novo-codigo`)
      .set(bearer());
    expect(acao.status, JSON.stringify(acao.body)).toBe(422);
    expect((await statusDoEvento(deOutraLoja.evento_id)).erro_codigo).toBe('PAYLOAD_INVALIDO');
    // E o caixa da loja 2 com o código da loja 2 entra.
    const p2 = await novoPonto(loja2, 2);
    const [ok] = await pushOk(p2, [evento(p2, 'vale.emitido', emissao(p2, '5.00'))]);
    expect(ok).toMatchObject({ status: 'aplicado' });
  });

  it('o saldo de todo vale é a soma dos movimentos', async () => {
    // Vales próprios (roda sozinho e em qualquer ordem): emissão, resgate, um ajuste gravado fora do handler (como a
    // reserva do teste push × reserva) e o resgate seguinte, que recalcula pela soma.
    const p = await novoPonto();
    const e = emissao(p, '30.00');
    const valeId = e.vales[0]!.id;
    await pushOk(p, [
      evento(p, 'vale.emitido', e),
      evento(p, 'vale.utilizado', resgate(p, valeId, '10.00', '30.00')),
    ]);
    await consultar(
      emp.nomeBanco,
      `insert into movimentos_vale (vale_id, tipo, valor, terminal_id, usuario_id, ocorrido_em)
       values ($1, 'ajuste', '-3.00', $2, $3, now())`,
      [valeId, p.terminal, operador],
    );
    const [ultimo] = await pushOk(p, [evento(p, 'vale.utilizado', resgate(p, valeId, '5.00', '20.00'))]);
    expect(ultimo).toMatchObject({ status: 'aplicado', resultado: { saldo: '12.00' } });
    // Todos os vales da empresa: os deste teste e os dos outros, quando rodaram antes.
    const [{ n }] = (await consultar<{ n: number }>(
      emp.nomeBanco,
      'select count(*)::int as n from vales',
    )) as [{ n: number }];
    expect(n).toBeGreaterThan(0);
    const divergentes = await consultar<{ id: string }>(
      emp.nomeBanco,
      `select v.id from vales v
        where v.saldo <> coalesce((select sum(m.valor) from movimentos_vale m where m.vale_id = v.id), 0)`,
    );
    expect(divergentes).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// F3-B42: o vale como pagamento da venda v3 e o estorno no cancelamento (SYNC 10.1, 10.4, 14.4; D212, D215)

/** Centavos de um decimal com 2 casas e de volta (os totais das vendas de teste). */
const centavos = (v: string) => Math.round(Number(v) * 100);
const decimal = (c: number) => (c / 100).toFixed(2);

/** Um pagamento da venda de teste: com `valeId`, na forma vale; sem, em dinheiro. */
interface PagamentoTeste {
  valor: string;
  valeId?: string;
}

/** Venda finalizada de 1 unidade paga com os pagamentos dados (o total é a soma deles). */
function vendaPaga(p: Ponto, produto: string, pagamentos: PagamentoTeste[]) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(0.5);
  const total = decimal(pagamentos.reduce((t, pg) => t + centavos(pg.valor), 0));
  return {
    vendas: {
      id,
      numero,
      numero_exibicao: `L01-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
      ...linhaDoPonto(p),
      sessao_caixa_id: p.sessao,
      tipo: 'pdv',
      status: 'finalizada',
      dia_operacional: '2026-12-24',
      operador_id: operador,
      cliente_id: null,
      subtotal_bruto: total,
      total,
      iniciada_em: finalizada,
      finalizada_em: finalizada as string | null,
    },
    itens_venda: [
      {
        id: uuidv7(),
        venda_id: id,
        sequencia: 1,
        produto_id: produto,
        descricao: 'PRODUTO DO VALE',
        unidade: 'UN',
        quantidade: '1.000',
        preco_tabela: `${total}00`,
        preco_unitario: `${total}00`,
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
      forma_pagamento_id: dinheiro,
      descricao_forma: pg.valeId ? 'Vale' : 'Dinheiro',
      meio_pagamento_fiscal: pg.valeId ? '99' : '01',
      tipo_forma: pg.valeId ? 'vale' : 'dinheiro',
      valor: pg.valor,
      lanca_quitada: true,
      vale_id: pg.valeId ?? null,
    })),
    vasilhames: [],
  };
}

type VendaTeste = ReturnType<typeof vendaPaga>;

/**
 * `venda.cancelada` forma A da venda: o estorno de cada pagamento (pela ordem dos pagamentos) e, com `devolvido`, o
 * `estorno_venda` desse valor na forma Dinheiro.
 */
function cancelamentoA(p: Ponto, v: VendaTeste, estornos: string[], devolvido?: string) {
  const em = agora();
  return {
    vendas: {
      id: v.vendas.id,
      status: 'cancelada',
      cancelada_em: em,
      cancelada_por_id: operador,
      cancelamento_autorizado_por_id: operador,
      motivo_cancelamento: 'Cliente desistiu da compra depois de pagar',
      cancelamento_origem: 'pdv',
    },
    sessao_caixa_cancelamento_id: p.sessao,
    pagamentos_venda: v.pagamentos_venda.map((pg, n) => ({
      id: pg.id,
      status: 'estornado',
      estorno: estornos[n]!,
    })),
    movimentos_caixa: devolvido
      ? [
          {
            id: uuidv7(),
            sessao_caixa_id: p.sessao,
            ...linhaDoPonto(p),
            tipo: 'estorno_venda',
            forma_pagamento_id: dinheiro,
            valor: devolvido,
            operador_id: operador,
            quem_retira_usuario_id: null,
            quem_retira_nome: null,
            observacao: null,
            inf_adicionais: null,
            ocorrido_em: em,
            autorizado_por_id: operador,
            troca_id: null,
          },
        ]
      : [],
  };
}

/** A reserva do caixa online (14.4, F3-B45) gravada direto, como a rota vai gravar. */
const reservar = (valeId: string, p: Ponto, vendaId: string, pagamentoId: string, valor: string) =>
  consultar(
    emp.nomeBanco,
    `insert into reservas_vale (vale_id, terminal_id, venda_id, pagamento_venda_id, valor, expira_em)
     values ($1, $2, $3, $4, $5, now() + interval '10 minutes')`,
    [valeId, p.terminal, vendaId, pagamentoId, valor],
  );

const statusReserva = async (pagamentoId: string) =>
  (
    await consultar<{ status: string; consumida_em: Date | null; liberada_em: Date | null }>(
      emp.nomeBanco,
      'select status, consumida_em, liberada_em from reservas_vale where pagamento_venda_id = $1',
      [pagamentoId],
    )
  )[0];

describe('o vale como pagamento da venda v3 e o estorno (F3-B42; SYNC 10.4, 14.4)', () => {
  it('uso parcial e total: a utilização pela venda, a reserva consumida, e o reenvio não baixa duas vezes', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO PAGO COM VALE B42');
    const e = emissao(p, '30.00');
    const valeId = e.vales[0]!.id;
    await pushOk(p, [evento(p, 'vale.emitido', e)]);
    const parcial = vendaPaga(p, produto, [{ valor: '12.00', valeId }]);
    const pg = parcial.pagamentos_venda[0]!.id;
    await reservar(valeId, p, parcial.vendas.id, pg, '12.00');
    const ev = evento(p, 'venda.finalizada', parcial, 3);
    const [r] = await pushOk(p, [ev]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { vales: { utilizacoes: 1, reservas_consumidas: 1 } },
    });
    expect(await vale(valeId)).toMatchObject({ saldo: '18.00', status: 'ativo' });
    expect(await statusReserva(pg)).toMatchObject({ status: 'consumida', consumida_em: expect.any(Date) });
    expect((await movimentos(valeId)).filter((m) => m.tipo === 'utilizacao')).toEqual([
      {
        id: expect.any(String),
        tipo: 'utilizacao',
        valor: '-12.00',
        pagamento_venda_id: pg,
        evento_id: ev.evento_id,
      },
    ]);
    // O PDV gera o evento de novo: a venda já existe, nada é baixado outra vez.
    const [de_novo] = await pushOk(p, [evento(p, 'venda.finalizada', parcial, 3)]);
    expect(de_novo).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(await vale(valeId)).toMatchObject({ saldo: '18.00' });
    // O resto do vale numa venda mista: o vale zera e fica utilizado.
    const total = vendaPaga(p, produto, [{ valor: '18.00', valeId }, { valor: '2.50' }]);
    const [r2] = await pushOk(p, [evento(p, 'venda.finalizada', total, 3)]);
    expect(r2).toMatchObject({ status: 'aplicado', resultado: { vales: { utilizacoes: 1 } } });
    expect(await vale(valeId)).toMatchObject({ saldo: '0.00', status: 'utilizado' });
    expect(await alertasDoVale('VALE_SALDO_NEGATIVO', valeId)).toEqual([]);
  });

  it('o mesmo vale em dois caixas offline: as duas vendas entram, o saldo fica negativo e o alerta tem as duas', async () => {
    const p1 = await novoPonto();
    const p2 = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE EM DOIS CAIXAS');
    const e = emissao(p1, '20.00');
    const valeId = e.vales[0]!.id;
    await pushOk(p1, [evento(p1, 'vale.emitido', e)]);
    // Os dois caixas viam os 20,00 do vale e venderam 15,00 cada um sem internet.
    const v1 = vendaPaga(p1, produto, [{ valor: '15.00', valeId }]);
    const v2 = vendaPaga(p2, produto, [{ valor: '15.00', valeId }]);
    const [a, b] = await Promise.all([
      pushOk(p1, [evento(p1, 'venda.finalizada', v1, 3)]),
      pushOk(p2, [evento(p2, 'venda.finalizada', v2, 3)]),
    ]);
    expect([a![0]!.status, b![0]!.status]).toEqual(['aplicado', 'aplicado']);
    expect(await vale(valeId)).toMatchObject({ saldo: '-10.00', status: 'utilizado' });
    const [alerta] = await alertasDoVale('VALE_SALDO_NEGATIVO', valeId);
    expect(alerta).toMatchObject({ severidade: 'critico', dados: { saldo: '-10.00' } });
    const usos = (alerta!.dados.utilizacoes as Array<{ venda_id: string; terminal_id: string }>).map((u) => [
      u.venda_id,
      u.terminal_id,
    ]);
    expect(usos.sort()).toEqual(
      [
        [v1.vendas.id, p1.terminal],
        [v2.vendas.id, p2.terminal],
      ].sort(),
    );
  });

  it('a venda antes do vale: um VALE_DESCONHECIDO por pagamento; a cancelada antes de o vale chegar não é lançada', async () => {
    const emissor = await novoPonto();
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VENDA ANTES DO VALE');
    const e = emissao(emissor, '40.00');
    const valeId = e.vales[0]!.id;
    const fica = vendaPaga(p, produto, [{ valor: '10.00', valeId }]);
    const cancelada = vendaPaga(p, produto, [{ valor: '5.00', valeId }]);
    const res = await pushOk(p, [
      evento(p, 'venda.finalizada', fica, 3),
      evento(p, 'venda.finalizada', cancelada, 3),
    ]);
    expect(res).toMatchObject([
      { status: 'aplicado', resultado: { vales: { pendentes: 1 } } },
      { status: 'aplicado', resultado: { vales: { pendentes: 1 } } },
    ]);
    for (const r of res) expect(r.resultado!.alertas).toContain('VALE_DESCONHECIDO');
    const abertos = await alertasDoVale('VALE_DESCONHECIDO', valeId);
    expect(abertos.map((a) => a.chave_deduplicacao).sort()).toEqual(
      [fica, cancelada].map((v) => `vale_desconhecido:${v.pagamentos_venda[0]!.id}`).sort(),
    );
    expect(abertos[0]).toMatchObject({
      severidade: 'aviso',
      resolvido_em: null,
      dados: { origem: 'venda', terminal_id: p.terminal, usuario_id: operador },
    });
    // O caixa cancela uma delas antes de o vale chegar: o alerta dela fecha e nada é lançado.
    const [c] = await pushOk(p, [
      evento(p, 'venda.cancelada', cancelamentoA(p, cancelada, ['vale_restituido'])),
    ]);
    expect(c, JSON.stringify(c)).toMatchObject({
      status: 'aplicado',
      resultado: { vales_pendentes_fechados: 1 },
    });
    const [emitido] = await pushOk(emissor, [evento(emissor, 'vale.emitido', e)]);
    expect(emitido).toMatchObject({
      status: 'aplicado',
      resultado: { saldo: '30.00', utilizacoes_pendentes: 1 },
    });
    expect((await movimentos(valeId)).map((m) => [m.tipo, m.valor, m.pagamento_venda_id])).toEqual([
      ['emissao', '40.00', null],
      ['utilizacao', '-10.00', fica.pagamentos_venda[0]!.id],
    ]);
    const depois = await alertasDoVale('VALE_DESCONHECIDO', valeId);
    expect(depois.every((a) => a.resolvido_em !== null)).toBe(true);
    expect(depois.map((a) => a.resolucao).sort()).toEqual(
      [
        'Vale recebido: a utilização foi lançada no saldo.',
        'Venda cancelada antes de o vale chegar: nenhuma utilização a lançar.',
      ].sort(),
    );
  });

  it('o pagamento da venda num vale.utilizado forjado é recusado: o vale baixa uma vez só', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE FORJADO');
    const e = emissao(p, '20.00');
    const valeId = e.vales[0]!.id;
    const v = vendaPaga(p, produto, [{ valor: '15.00', valeId }]);
    await pushOk(p, [evento(p, 'vale.emitido', e), evento(p, 'venda.finalizada', v, 3)]);
    expect(await vale(valeId)).toMatchObject({ saldo: '5.00' });
    const forjado: Payload = resgate(p, valeId, '15.00', '20.00');
    const [mov] = forjado.movimentos_vale as Payload[];
    forjado.movimentos_vale = [
      { ...mov, venda_id: v.vendas.id, pagamento_venda_id: v.pagamentos_venda[0]!.id },
    ];
    const [r] = await pushOk(p, [evento(p, 'vale.utilizado', forjado)]);
    expect(r).toMatchObject({ status: 'rejeitado', erro: { codigo: 'PAYLOAD_INVALIDO' } });
    expect(await vale(valeId)).toMatchObject({ saldo: '5.00' });
    expect((await movimentos(valeId)).filter((m) => m.tipo === 'utilizacao')).toHaveLength(1);
  });

  it('a v1 e a v2 com pagamento em vale não baixam, nem pelo "Aplicar com novo número"; a v3, sim, uma vez', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE VERSOES');
    const e = emissao(p, '50.00');
    const valeId = e.vales[0]!.id;
    const ocupa = vendaPaga(p, produto, [{ valor: '1.00' }]);
    await pushOk(p, [evento(p, 'vale.emitido', e), evento(p, 'venda.finalizada', ocupa, 3)]);
    // Direto: a v1 grava o pagamento em vale sem baixar (a forma é indisponível no caixa instalado).
    const v1 = vendaPaga(p, produto, [{ valor: '4.00', valeId }]);
    const [direta] = await pushOk(p, [evento(p, 'venda.finalizada', v1, 1)]);
    expect(direta).toMatchObject({ status: 'aplicado' });
    expect(direta!.resultado).not.toHaveProperty('vales');
    // As três versões com o número de uma venda já gravada (caixa restaurado): erro e o Reprocessar com novo número.
    const colidem = [1, 2, 3].map((versao) => {
      const v = vendaPaga(p, produto, [{ valor: `${versao}.00`, valeId }]);
      v.vendas.numero = ocupa.vendas.numero;
      v.vendas.numero_exibicao = ocupa.vendas.numero_exibicao;
      return { v, ev: evento(p, 'venda.finalizada', v, versao) };
    });
    const res = await pushOk(
      p,
      colidem.map((c) => c.ev),
    );
    expect(res.map((x) => x.erro?.codigo)).toEqual([
      'NUMERO_VENDA_DUPLICADO',
      'NUMERO_VENDA_DUPLICADO',
      'NUMERO_VENDA_DUPLICADO',
    ]);
    for (const { ev } of colidem) {
      const linha = await statusDoEvento(ev.evento_id);
      const r = await amb.http().post(`/api/eventos-recebidos/${linha.id}/aplicar-novo-numero`).set(bearer());
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body).toMatchObject({ status: 'aplicado' });
    }
    // Só a v3 baixou: 50 − 3.
    expect((await movimentos(valeId)).filter((m) => m.tipo === 'utilizacao')).toMatchObject([
      { valor: '-3.00', pagamento_venda_id: colidem[2]!.v.pagamentos_venda[0]!.id },
    ]);
    expect(await vale(valeId)).toMatchObject({ saldo: '47.00' });
  });

  it('cancelamento no caixa: o vale volta (uma vez só); devolver o vale em dinheiro e o vale_restituido fora dele, recusados', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE CANCELA CAIXA');
    const e = emissao(p, '30.00');
    const valeId = e.vales[0]!.id;
    const v = vendaPaga(p, produto, [{ valor: '12.00', valeId }, { valor: '8.00' }]);
    // Uma venda igual para cada recusa (o cancelamento recusado retém os seguintes da mesma venda, SYNC 8.5).
    const r1 = vendaPaga(p, produto, [{ valor: '1.00', valeId }, { valor: '8.00' }]);
    const r2 = vendaPaga(p, produto, [{ valor: '1.00', valeId }, { valor: '8.00' }]);
    await pushOk(p, [
      evento(p, 'vale.emitido', e),
      evento(p, 'venda.finalizada', v, 3),
      evento(p, 'venda.finalizada', r1, 3),
      evento(p, 'venda.finalizada', r2, 3),
    ]);
    expect(await vale(valeId)).toMatchObject({ saldo: '16.00' });
    const emDinheiro = cancelamentoA(p, r1, ['devolvido_em_dinheiro', 'dinheiro_devolvido'], '9.00');
    const foraDoVale = cancelamentoA(p, r2, ['vale_restituido', 'vale_restituido']);
    const recusados = await pushOk(p, [
      evento(p, 'venda.cancelada', emDinheiro),
      evento(p, 'venda.cancelada', foraDoVale),
    ]);
    expect(recusados.map((x) => [x.status, x.erro?.codigo])).toEqual([
      ['rejeitado', 'PAYLOAD_INVALIDO'],
      ['rejeitado', 'PAYLOAD_INVALIDO'],
    ]);
    expect(await vale(valeId)).toMatchObject({ saldo: '16.00' });
    const certo = cancelamentoA(p, v, ['vale_restituido', 'dinheiro_devolvido'], '8.00');
    const [r] = await pushOk(p, [evento(p, 'venda.cancelada', certo)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { vales_estornados: 1, valor_volta_ao_vale: '12.00' },
    });
    expect(await vale(valeId)).toMatchObject({ saldo: '28.00', status: 'ativo' });
    expect(
      (await movimentos(valeId))
        .filter((m) => m.pagamento_venda_id === v.pagamentos_venda[0]!.id)
        .map((m) => [m.tipo, m.valor]),
    ).toEqual([
      ['utilizacao', '-12.00'],
      ['estorno_utilizacao', '12.00'],
    ]);
    // O mesmo cancelamento de novo: já existe, o vale não volta duas vezes.
    const [de_novo] = await pushOk(p, [evento(p, 'venda.cancelada', certo)]);
    expect(de_novo).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(await vale(valeId)).toMatchObject({ saldo: '28.00' });
  });

  it('"Cancelar e refazer" (transferido): o vale não volta no cancelamento e a baixa passa para a venda refeita', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE TRANSFERIDO');
    const e = emissao(p, '30.00');
    const valeId = e.vales[0]!.id;
    const antiga = vendaPaga(p, produto, [{ valor: '10.00', valeId }]);
    await pushOk(p, [evento(p, 'vale.emitido', e), evento(p, 'venda.finalizada', antiga, 3)]);
    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamentoA(p, antiga, ['transferido']))]);
    expect(c, JSON.stringify(c)).toMatchObject({ status: 'aplicado' });
    expect(c!.resultado).not.toHaveProperty('vales_estornados');
    expect(await vale(valeId)).toMatchObject({ saldo: '20.00' });
    const refeita = vendaPaga(p, produto, [{ valor: '10.00', valeId }]);
    const pagamento: Payload = refeita.pagamentos_venda[0]!;
    pagamento.transferido_de_id = antiga.pagamentos_venda[0]!.id;
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', refeita, 3)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { vales: { utilizacoes: 1, transferidas: 1 } },
    });
    // A baixa passou de um pagamento para o outro: o saldo não muda.
    expect(await vale(valeId)).toMatchObject({ saldo: '20.00' });
    // (Ordenados: o estorno e a utilização nova têm a mesma hora, a da venda refeita.)
    const linhas = (await movimentos(valeId)).map((m) => [m.tipo, m.valor, m.pagamento_venda_id ?? '']);
    expect(linhas.sort()).toEqual(
      [
        ['emissao', '30.00', ''],
        ['utilizacao', '-10.00', antiga.pagamentos_venda[0]!.id],
        ['estorno_utilizacao', '10.00', antiga.pagamentos_venda[0]!.id],
        ['utilizacao', '-10.00', refeita.pagamentos_venda[0]!.id],
      ].sort(),
    );
  });

  it('forma B: a venda em andamento cancelada libera as reservas ativas dela, sem mexer no saldo', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE FORMA B');
    const e = emissao(p, '25.00');
    const valeId = e.vales[0]!.id;
    await pushOk(p, [evento(p, 'vale.emitido', e)]);
    const b = vendaPaga(p, produto, [{ valor: '10.00', valeId }]);
    const pg = b.pagamentos_venda[0]!.id;
    const removido = uuidv7();
    const deOutraVenda = uuidv7();
    await reservar(valeId, p, b.vendas.id, pg, '10.00');
    // O pagamento removido antes do cancelamento (não vem no payload) e a reserva de outra venda.
    await reservar(valeId, p, b.vendas.id, removido, '3.00');
    await reservar(valeId, p, uuidv7(), deOutraVenda, '2.00');
    const emAndamento = {
      ...b,
      vendas: {
        ...b.vendas,
        status: 'cancelada',
        finalizada_em: null,
        cancelada_em: agora(),
        cancelada_por_id: operador,
        cancelamento_autorizado_por_id: operador,
        motivo_cancelamento: 'Cliente desistiu antes de pagar a compra',
        cancelamento_origem: 'pdv',
      },
    };
    const [r] = await pushOk(p, [evento(p, 'venda.cancelada', emAndamento)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { em_andamento: true, reservas_vale_liberadas: 2 },
    });
    expect(await statusReserva(pg)).toMatchObject({ status: 'liberada', liberada_em: expect.any(Date) });
    expect(await statusReserva(removido)).toMatchObject({ status: 'liberada' });
    expect(await statusReserva(deOutraVenda)).toMatchObject({ status: 'ativa' });
    expect(await vale(valeId)).toMatchObject({ saldo: '25.00' });
    expect(await movimentos(valeId)).toHaveLength(1);
  });

  it('cancelamento pelo ERP: a venda mista e a paga só com vale (prévia, forma, auditoria); o do caixa depois não devolve de novo', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE CANCELA ERP');
    const e = emissao(p, '100.00');
    const valeId = e.vales[0]!.id;
    const mista = vendaPaga(p, produto, [{ valor: '30.00', valeId }, { valor: '20.00' }]);
    const soVale = vendaPaga(p, produto, [{ valor: '25.00', valeId }]);
    await pushOk(p, [
      evento(p, 'vale.emitido', e),
      evento(p, 'venda.finalizada', mista, 3),
      evento(p, 'venda.finalizada', soVale, 3),
    ]);
    expect(await vale(valeId)).toMatchObject({ saldo: '45.00' });
    // A sessão fechada (a venda de caixa fechado é a que o ERP cancela, D112).
    await consultar(
      emp.nomeBanco,
      "update sessoes_caixa set status = 'fechada', fechada_em = now() where id = $1",
      [p.sessao],
    );
    const previa = (vendaId: string) => amb.http().get(`/api/vendas/${vendaId}/cancelamento`).set(bearer());
    const cancelar = (vendaId: string, corpo: Payload) =>
      amb
        .http()
        .post(`/api/vendas/${vendaId}/cancelar`)
        .set(bearer())
        .send({ motivo: 'Venda registrada com erro no caixa', confirmarAvisos: true, ...corpo });
    const auditoria = async (vendaId: string) =>
      (
        await consultar<{ descricao: string; depois: Payload }>(
          emp.nomeBanco,
          `select descricao, depois from auditoria
            where entidade = 'vendas' and registro_id = $1 and acao = 'cancelar' and origem = 'erp'`,
          [vendaId],
        )
      )[0]!;

    // Mista: R$ 30 voltam ao vale e a forma vale só para os R$ 20.
    const pm = await previa(mista.vendas.id);
    expect(pm.status, JSON.stringify(pm.body)).toBe(200);
    expect(pm.body).toMatchObject({
      podeCancelar: true,
      exigeFormaDevolucao: true,
      valorVoltaAoVale: '30.00',
      valorADevolver: '20.00',
    });
    const semForma = await cancelar(mista.vendas.id, {});
    expect(semForma.status).toBe(422);
    expect(semForma.body.campos).toHaveProperty('formaDevolucao');
    const rm = await cancelar(mista.vendas.id, { formaDevolucao: 'dinheiro_cofre' });
    expect(rm.status, JSON.stringify(rm.body)).toBe(200);
    expect(await vale(valeId)).toMatchObject({ saldo: '75.00' });
    const am = await auditoria(mista.vendas.id);
    expect(am.descricao).toContain('R$ 30,00 voltam ao vale');
    expect(am.descricao).toContain('devolução ao cliente de R$ 20,00: Dinheiro do cofre');
    expect(am.depois).toMatchObject({
      forma_devolucao: 'dinheiro_cofre',
      valor_volta_ao_vale: '30.00',
      valor_a_devolver: '20.00',
      vales_estornados: 1,
      pendente_fase_4: { forma_devolucao: 'dinheiro_cofre', valor: '20.00' },
    });

    // Paga só com vale: não pede a forma, e o vale volta inteiro.
    const ps = await previa(soVale.vendas.id);
    expect(ps.body).toMatchObject({
      podeCancelar: true,
      exigeFormaDevolucao: false,
      valorVoltaAoVale: '25.00',
      valorADevolver: '0.00',
    });
    const rs = await cancelar(soVale.vendas.id, {});
    expect(rs.status, JSON.stringify(rs.body)).toBe(200);
    expect(await vale(valeId)).toMatchObject({ saldo: '100.00', status: 'ativo' });
    expect((await auditoria(soVale.vendas.id)).depois).toMatchObject({
      forma_devolucao: null,
      valor_volta_ao_vale: '25.00',
      valor_a_devolver: '0.00',
      pendente_fase_4: { forma_devolucao: null, valor: null },
    });
    const estornos = (await movimentos(valeId)).filter((m) => m.tipo === 'estorno_utilizacao');
    expect(estornos.map((m) => [m.valor, m.evento_id])).toEqual([
      ['30.00', null],
      ['25.00', null],
    ]);

    // O caixa também cancelou a mista (offline): CANCELAMENTO_DUPLO, e o vale não volta de novo.
    const [duplo] = await pushOk(p, [
      evento(
        p,
        'venda.cancelada',
        cancelamentoA(p, mista, ['vale_restituido', 'dinheiro_devolvido'], '20.00'),
      ),
    ]);
    expect(duplo, JSON.stringify(duplo)).toMatchObject({
      status: 'aplicado',
      resultado: { cancelamento_duplo: true },
    });
    expect(await vale(valeId)).toMatchObject({ saldo: '100.00' });
    expect((await movimentos(valeId)).filter((m) => m.tipo === 'estorno_utilizacao')).toHaveLength(2);
  });

  it('a v3 recusa o pagamento em vale sem o vale_id e o vale_id em outra forma; a v2 continua gravando como hoje', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE CRITERIO UNICO');
    const e = emissao(p, '50.00');
    const valeId = e.vales[0]!.id;
    await pushOk(p, [evento(p, 'vale.emitido', e)]);
    /** O pagamento em vale sem o `vale_id` e o `vale_id` num pagamento em dinheiro. */
    const foraDoCriterio = () => {
      const semId = vendaPaga(p, produto, [{ valor: '50.00', valeId }]);
      (semId.pagamentos_venda[0] as Payload).vale_id = null;
      const emDinheiro = vendaPaga(p, produto, [{ valor: '50.00' }]);
      (emDinheiro.pagamentos_venda[0] as Payload).vale_id = valeId;
      return [semId, emDinheiro];
    };
    const v3 = foraDoCriterio().map((v) => evento(p, 'venda.finalizada', v, 3));
    const res = await pushOk(p, v3);
    expect(res.map((x) => [x.status, x.erro?.codigo])).toEqual([
      ['rejeitado', 'PAYLOAD_INVALIDO'],
      ['rejeitado', 'PAYLOAD_INVALIDO'],
    ]);
    expect((await statusDoEvento(v3[1]!.evento_id)).resultado).toMatchObject({
      detalhes: { pagamentos: [{ tipo_forma: 'dinheiro' }] },
    });
    // A v2 (o caixa instalado) grava as duas como antes, sem baixar o vale.
    const v2 = await pushOk(
      p,
      foraDoCriterio().map((v) => evento(p, 'venda.finalizada', v, 2)),
    );
    expect(v2.map((x) => x.status)).toEqual(['aplicado', 'aplicado']);
    expect(await vale(valeId)).toMatchObject({ saldo: '50.00' });
    expect(await movimentos(valeId)).toHaveLength(1);
  });

  it('o pagamento gravado fora do critério: não baixa o vale que chega depois, e o vale da v3 sem o vale_id não sai em dinheiro', async () => {
    // Vendas gravadas antes da conferência da v3 (o pagamento mudado direto no banco): a mesma regra pela forma.
    const emissor = await novoPonto();
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE GRAVADO FORA');
    const e = emissao(emissor, '40.00');
    const valeId = e.vales[0]!.id;
    const antes = vendaPaga(p, produto, [{ valor: '10.00', valeId }]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', antes, 3)]);
    expect(r).toMatchObject({ status: 'aplicado', resultado: { vales: { pendentes: 1 } } });
    await consultar(emp.nomeBanco, "update pagamentos_venda set tipo_forma = 'dinheiro' where id = $1", [
      antes.pagamentos_venda[0]!.id,
    ]);
    await pushOk(emissor, [evento(emissor, 'vale.emitido', e)]);
    expect(await vale(valeId)).toMatchObject({ saldo: '40.00' });
    expect((await movimentos(valeId)).map((m) => m.tipo)).toEqual(['emissao']);
    // A venda v3 paga com vale e o pagamento sem o `vale_id`: o vale não volta em dinheiro (D215).
    const semId = vendaPaga(p, produto, [{ valor: '5.00', valeId }]);
    await pushOk(p, [evento(p, 'venda.finalizada', semId, 3)]);
    await consultar(emp.nomeBanco, 'update pagamentos_venda set vale_id = null where id = $1', [
      semId.pagamentos_venda[0]!.id,
    ]);
    const [c] = await pushOk(p, [
      evento(p, 'venda.cancelada', cancelamentoA(p, semId, ['devolvido_em_dinheiro'], '5.00')),
    ]);
    expect(c).toMatchObject({ status: 'rejeitado', erro: { codigo: 'PAYLOAD_INVALIDO' } });
  });

  it('"Cancelar e refazer": o transferido_de_id que não é de uma venda cancelada do caixa, no mesmo vale e valor, é recusado', async () => {
    const p = await novoPonto();
    const outraLoja = await novoPonto(loja2, 2);
    const produto = await criarProduto('PRODUTO VALE TRANSFERIDO RECUSADO');
    const e = emissao(p, '100.00');
    const outro = emissao(p, '100.00');
    const valeId = e.vales[0]!.id;
    const outroVale = outro.vales[0]!.id;
    const finalizada = vendaPaga(p, produto, [{ valor: '10.00', valeId }]);
    const cancelada = vendaPaga(p, produto, [{ valor: '10.00', valeId }]);
    const emDinheiro = vendaPaga(p, produto, [{ valor: '10.00' }]);
    await pushOk(p, [
      evento(p, 'vale.emitido', e),
      evento(p, 'vale.emitido', outro),
      evento(p, 'venda.finalizada', finalizada, 3),
      evento(p, 'venda.finalizada', cancelada, 3),
      evento(p, 'venda.finalizada', emDinheiro, 3),
    ]);
    const cancelamentos = await pushOk(p, [
      evento(p, 'venda.cancelada', cancelamentoA(p, cancelada, ['transferido'])),
      evento(p, 'venda.cancelada', cancelamentoA(p, emDinheiro, ['dinheiro_devolvido'], '10.00')),
    ]);
    expect(cancelamentos.map((x) => x.status)).toEqual(['aplicado', 'aplicado']);
    expect(await vale(valeId)).toMatchObject({ saldo: '80.00' });
    const origem = cancelada.pagamentos_venda[0]!.id;
    /** A venda refeita no `ponto` com um pagamento por item de `pagamentos`, cada um transferido do seu. */
    const refeita = (ponto: Ponto, pagamentos: Array<PagamentoTeste & { de: string }>) => {
      const v = vendaPaga(ponto, produto, pagamentos);
      v.pagamentos_venda.forEach((pg, n) => ((pg as Payload).transferido_de_id = pagamentos[n]!.de));
      return v;
    };
    const casos: Array<[string, Ponto, VendaTeste]> = [
      ['pagamento de origem inexistente', p, refeita(p, [{ valor: '10.00', valeId, de: uuidv7() }])],
      [
        'a venda do pagamento de origem não está cancelada',
        p,
        refeita(p, [{ valor: '10.00', valeId, de: finalizada.pagamentos_venda[0]!.id }]),
      ],
      [
        'pagamento de origem de outro caixa',
        outraLoja,
        refeita(outraLoja, [{ valor: '10.00', valeId, de: origem }]),
      ],
      [
        'pagamento de origem de outra forma',
        p,
        refeita(p, [{ valor: '10.00', valeId, de: emDinheiro.pagamentos_venda[0]!.id }]),
      ],
      [
        'pagamento de origem de outro vale',
        p,
        refeita(p, [{ valor: '10.00', valeId: outroVale, de: origem }]),
      ],
      ['pagamento de origem com outro valor', p, refeita(p, [{ valor: '9.00', valeId, de: origem }])],
      [
        'pagamento de origem citado duas vezes',
        p,
        refeita(p, [
          { valor: '10.00', valeId, de: origem },
          { valor: '10.00', valeId, de: origem },
        ]),
      ],
    ];
    for (const [motivo, ponto, v] of casos) {
      const ev = evento(ponto, 'venda.finalizada', v, 3);
      const [r] = await pushOk(ponto, [ev]);
      expect(r, motivo).toMatchObject({ status: 'rejeitado', erro: { codigo: 'PAYLOAD_INVALIDO' } });
      expect((await statusDoEvento(ev.evento_id)).resultado, motivo).toMatchObject({
        detalhes: { pagamentos: expect.arrayContaining([expect.objectContaining({ motivo })]) },
      });
    }
    // Nenhuma das recusadas mexeu nos vales: o pagamento da venda que continua finalizada não voltou ao vale.
    expect(await vale(valeId)).toMatchObject({ saldo: '80.00' });
    expect(await vale(outroVale)).toMatchObject({ saldo: '100.00' });
    // A certa passa a baixa; outra venda que cite o mesmo pagamento depois é recusada.
    const [certa] = await pushOk(p, [
      evento(p, 'venda.finalizada', refeita(p, [{ valor: '10.00', valeId, de: origem }]), 3),
    ]);
    expect(certa).toMatchObject({ status: 'aplicado', resultado: { vales: { transferidas: 1 } } });
    const deNovo = evento(p, 'venda.finalizada', refeita(p, [{ valor: '10.00', valeId, de: origem }]), 3);
    const [recusada] = await pushOk(p, [deNovo]);
    expect(recusada).toMatchObject({ status: 'rejeitado', erro: { codigo: 'PAYLOAD_INVALIDO' } });
    expect((await statusDoEvento(deNovo.evento_id)).resultado).toMatchObject({
      detalhes: { pagamentos: [{ motivo: 'pagamento de origem já transferido para outra venda' }] },
    });
    expect(await vale(valeId)).toMatchObject({ saldo: '80.00' });
  });

  it('a venda v3 paga com o vale cancelado abre o VALE_INVALIDO_UTILIZADO pela hora da finalização, com a utilização lançada', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE CANCELADO NA VENDA');
    const e = emissao(p, '20.00');
    const valeId = e.vales[0]!.id;
    await pushOk(p, [
      evento(p, 'vale.emitido', e),
      evento(p, 'vale.cancelado', cancelamento(p, valeId, '20.00')),
    ]);
    // Iniciada antes do cancelamento do vale (há 1,5 h) e finalizada depois: vale a hora da finalização.
    const v = vendaPaga(p, produto, [{ valor: '5.00', valeId }]);
    v.vendas.iniciada_em = horasAtras(3);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { vales: { utilizacoes: 1 } },
    });
    expect(r!.resultado!.alertas).toContain('VALE_INVALIDO_UTILIZADO');
    expect(await alertasDoVale('VALE_INVALIDO_UTILIZADO', valeId)).toMatchObject([
      {
        severidade: 'critico',
        dados: {
          vale_id: valeId,
          motivo: 'cancelado',
          valor: '-5.00',
          ocorrido_em: v.vendas.finalizada_em,
          terminal_id: p.terminal,
        },
      },
    ]);
    expect((await movimentos(valeId)).filter((m) => m.tipo === 'utilizacao')).toMatchObject([
      { valor: '-5.00', pagamento_venda_id: v.pagamentos_venda[0]!.id },
    ]);
    expect(await vale(valeId)).toMatchObject({ saldo: '-5.00', status: 'cancelado' });
  });

  it('a reserva que venceu antes de a venda chegar também passa a consumida', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE RESERVA VENCIDA');
    const e = emissao(p, '30.00');
    const valeId = e.vales[0]!.id;
    await pushOk(p, [evento(p, 'vale.emitido', e)]);
    const v = vendaPaga(p, produto, [{ valor: '12.00', valeId }]);
    const pg = v.pagamentos_venda[0]!.id;
    await reservar(valeId, p, v.vendas.id, pg, '12.00');
    await consultar(
      emp.nomeBanco,
      "update reservas_vale set status = 'expirada', expira_em = now() - interval '1 minute' where pagamento_venda_id = $1",
      [pg],
    );
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { vales: { utilizacoes: 1, reservas_consumidas: 1 } },
    });
    expect(await statusReserva(pg)).toMatchObject({ status: 'consumida', consumida_em: expect.any(Date) });
  });

  it('a v1 e a v2 com pagamento em vale: o caixa cancela devolvendo em dinheiro e a prévia do ERP não conta o vale', async () => {
    const p = await novoPonto();
    const fechado = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE V1 V2 CANCELA');
    const e = emissao(p, '50.00');
    const valeId = e.vales[0]!.id;
    const v1 = vendaPaga(p, produto, [{ valor: '6.00', valeId }]);
    const v2 = vendaPaga(fechado, produto, [{ valor: '7.00', valeId }, { valor: '3.00' }]);
    await pushOk(p, [evento(p, 'vale.emitido', e), evento(p, 'venda.finalizada', v1, 1)]);
    await pushOk(fechado, [evento(fechado, 'venda.finalizada', v2, 2)]);
    // No caixa (0.14.x): o vale da v1 nunca baixou, e a devolução em dinheiro continua aceita.
    const [c] = await pushOk(p, [
      evento(p, 'venda.cancelada', cancelamentoA(p, v1, ['devolvido_em_dinheiro'], '6.00')),
    ]);
    expect(c, JSON.stringify(c)).toMatchObject({ status: 'aplicado' });
    expect(c!.resultado).not.toHaveProperty('vales_estornados');
    // Pelo ERP (a sessão fechada): nada volta ao vale, e a forma de devolução vale para o total.
    await consultar(
      emp.nomeBanco,
      "update sessoes_caixa set status = 'fechada', fechada_em = now() where id = $1",
      [fechado.sessao],
    );
    const previa = await amb.http().get(`/api/vendas/${v2.vendas.id}/cancelamento`).set(bearer());
    expect(previa.status, JSON.stringify(previa.body)).toBe(200);
    expect(previa.body).toMatchObject({
      podeCancelar: true,
      exigeFormaDevolucao: true,
      valorVoltaAoVale: '0.00',
      valorADevolver: '10.00',
    });
    expect(await vale(valeId)).toMatchObject({ saldo: '50.00' });
    expect((await movimentos(valeId)).map((m) => m.tipo)).toEqual(['emissao']);
  });

  it('cancelamento pelo ERP da venda v3 com o vale desconhecido: a prévia conta o vale, o alerta fecha e o vale chega cheio', async () => {
    const emissor = await novoPonto();
    const p = await novoPonto();
    const produto = await criarProduto('PRODUTO VALE DESCONHECIDO ERP');
    const e = emissao(emissor, '40.00');
    const valeId = e.vales[0]!.id;
    const v = vendaPaga(p, produto, [{ valor: '15.00', valeId }, { valor: '5.00' }]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    expect(r).toMatchObject({ status: 'aplicado', resultado: { vales: { pendentes: 1 } } });
    await consultar(
      emp.nomeBanco,
      "update sessoes_caixa set status = 'fechada', fechada_em = now() where id = $1",
      [p.sessao],
    );
    const previa = await amb.http().get(`/api/vendas/${v.vendas.id}/cancelamento`).set(bearer());
    expect(previa.status, JSON.stringify(previa.body)).toBe(200);
    expect(previa.body).toMatchObject({
      exigeFormaDevolucao: true,
      valorVoltaAoVale: '15.00',
      valorADevolver: '5.00',
    });
    const cancelada = await amb.http().post(`/api/vendas/${v.vendas.id}/cancelar`).set(bearer()).send({
      motivo: 'Venda registrada com erro no caixa',
      confirmarAvisos: true,
      formaDevolucao: 'dinheiro_cofre',
    });
    expect(cancelada.status, JSON.stringify(cancelada.body)).toBe(200);
    expect(await alertasDoVale('VALE_DESCONHECIDO', valeId)).toMatchObject([
      {
        chave_deduplicacao: `vale_desconhecido:${v.pagamentos_venda[0]!.id}`,
        resolvido_em: expect.any(Date),
        resolucao: 'Venda cancelada antes de o vale chegar: nenhuma utilização a lançar.',
      },
    ]);
    const [emitido] = await pushOk(emissor, [evento(emissor, 'vale.emitido', e)]);
    expect(emitido).toMatchObject({ status: 'aplicado', resultado: { saldo: '40.00' } });
    expect((await movimentos(valeId)).map((m) => m.tipo)).toEqual(['emissao']);
  });

  it('depois das vendas e dos cancelamentos, o saldo de todo vale continua a soma dos movimentos', async () => {
    const divergentes = await consultar<{ id: string }>(
      emp.nomeBanco,
      `select v.id from vales v
        where v.saldo <> coalesce((select sum(m.valor) from movimentos_vale m where m.vale_id = v.id), 0)`,
    );
    expect(divergentes).toEqual([]);
  });
});
