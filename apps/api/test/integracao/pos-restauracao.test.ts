/**
 * `db:pos-restauracao` (Fase 3, F3-B71; SYNC 6.3, 22.5; README da API › decisão 295): o banco da empresa volta a um
 * backup de "dias antes" (uma cópia do banco feita antes das mudanças e posta no lugar dele, como o `rename` do roteiro
 * do `infra/producao/README.md` › Restaurar) e o comando, com a API parada, deixa o caixa receber tudo de novo: a
 * `seq_versao` acima do maior cursor, toda linha que desce acima do cursor do caixa e com os mesmos dados, o vale e o
 * status de venda fora da janela de 90 dias intocados, a numeração nunca menor e o `ressincronizar` de cada terminal
 * que fala com a nuvem. Repetir é seguro.
 */
import { execFile } from 'node:child_process';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { montarCodigoVale, respostaPullSchema, type Ativar, type Fluxo } from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nomeRoleAplicacao } from '../../src/database/roles-empresa.js';
import { posMigracaoSemAdmin } from '../../src/plataforma/provisionamento.js';
import { TABELAS_DOS_FLUXOS } from '../../src/sync/fluxos.js';
import {
  ACAO_POS_RESTAURACAO,
  exigirApiParada,
  lerHistoricoPosRestauracao,
  posRestauracao,
  registrarPosRestauracao,
  SALTO_NUMERACAO_NUVEM,
  SALTO_SEQ_VERSAO,
  TETO_SEQ_VERSAO,
  type MarcaPosRestauracao,
} from '../../src/database/pos-restauracao.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  urlDoBanco,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
const PASTA_API = fileURLToPath(new URL('../..', import.meta.url));

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let caixa1: string;
let caixa2: string;
let caixa0: string;
/** O cursor do caixa depois da 1ª restauração (o que ele puxou das versões que o comando deu). */
let cursorDepoisDaPrimeira: number;
let tokenAdmin: string;
let admin: string;
let produto: string;
let terminal: string;
let tokenTerminal: string;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const bearer = () => ({ Authorization: `Bearer ${tokenAdmin}` });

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

interface Alteracao {
  tabela: string;
  versao: number;
  linha: Record<string, unknown>;
}

/** Páginas do fluxo desde `desde` até `tem_mais = false`, como o ciclo do PDV; devolve também o teto da 1ª página. */
async function puxar(
  fluxo: Fluxo,
  desde: number,
): Promise<{ alteracoes: Alteracao[]; cursor: number; teto: number }> {
  const alteracoes: Alteracao[] = [];
  let cursor = desde;
  let teto = -1;
  for (let i = 0; i < 200; i++) {
    const r = await amb
      .http()
      .get(`/sync/pull?fluxo=${fluxo}&desde=${cursor}&limite=2000`)
      .set(cabecalhos(tokenTerminal));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    respostaPullSchema.parse(r.body);
    if (teto < 0) teto = r.body.cursor_teto;
    alteracoes.push(...(r.body.alteracoes as Alteracao[]));
    cursor = r.body.novo_cursor;
    if (!r.body.tem_mais) return { alteracoes, cursor, teto };
  }
  throw new Error('pull não terminou');
}

/** Derruba as conexões da API com o banco da empresa (o pool reabre sob demanda), como o `docker stop genesis-api`. */
async function derrubarConexoes(banco: string) {
  await consultar(
    'postgres',
    'select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()',
    [banco],
  );
}

/** Só as conexões da API (a role de runtime), deixando a do comando aberta. */
async function derrubarConexoesDaApi(banco: string) {
  await consultar(
    'postgres',
    'select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and usename = $2',
    [banco, nomeRoleAplicacao(banco)],
  );
}

/** Por tabela que desce: o conteúdo sem `versao` e `atualizado_em`, para conferir que o toque não muda dado. */
async function conteudo(banco: string): Promise<Record<string, string>> {
  const c = await conectar(banco);
  try {
    const r: Record<string, string> = {};
    for (const t of TABELAS_DOS_FLUXOS) {
      const { rows } = await c.query<{ h: string | null }>(
        `select md5(string_agg(j, '|' order by j)) as h
           from (select (to_jsonb(x) - 'versao' - 'atualizado_em')::text as j from "${t}" x) s`,
      );
      r[t] = rows[0]?.h ?? '';
    }
    return r;
  } finally {
    await c.end();
  }
}

/** O histórico e o registro no controle, como a CLI faz. */
const historico = () => lerHistoricoPosRestauracao(amb.servicos.controle.db, emp.empresaId);
const registrar = (m: MarcaPosRestauracao) =>
  registrarPosRestauracao(amb.servicos.controle.db, emp.empresaId, m);

const umValor = async <T>(sql: string, params: unknown[] = []) =>
  (await consultar<{ v: T }>(emp.nomeBanco, sql, params))[0]!.v;

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  admin = (
    await consultar<{ id: string }>(emp.nomeBanco, "select id from usuarios where login = 'admin'")
  )[0]!.id;
  const caixas = await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into caixas (loja_id, numero, descricao) values ($1, 1, 'Caixa 01'), ($1, 2, 'Caixa 02') returning id",
    [loja],
  );
  caixa1 = caixas[0]!.id;
  caixa2 = caixas[1]!.id;
  // O caixa de sistema (00), que a nuvem numera sozinha (vales e vendas do ERP).
  caixa0 = (
    await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into caixas (loja_id, numero, descricao, sistema) values ($1, 0, 'Caixa 00', true) returning id",
      [loja],
    )
  )[0]!.id;
  const unidades = (await amb.http().get('/api/referencias/unidades').set(bearer())).body as Array<{
    id: string;
    sigla: string;
  }>;
  const p = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ unidadeId: unidades.find((u) => u.sigla === 'UN')!.id, nome: 'CERV RESTAURO', precoVenda: '5' });
  expect(p.status, JSON.stringify(p.body)).toBe(201);
  produto = p.body.id;
  const g = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set(bearer())
    .send({ lojaId: loja, caixaId: caixa1, descricao: 'PC do balcão', validadeHoras: 24 });
  expect(g.status, JSON.stringify(g.body)).toBe(201);
  const a = await amb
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
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  terminal = a.body.terminal_id;
  tokenTerminal = a.body.token;
  // Um terminal revogado do mesmo caixa, com um contador absurdo (fora da margem da decisão 212) e um cursor absurdo
  // (acima de 2^53 com o salto): nem comando, nem numeração, nem o salto da sequência vêm dele.
  await consultar(
    emp.nomeBanco,
    `insert into terminais (loja_id, caixa_id, descricao, status, ativado_em, revogado_em, venda_ultimo_numero,
                            cursor_pull)
     values ($1, $2, 'PC antigo', 'revogado', now() - interval '30 days', now() - interval '20 days', 99000000,
             $3::jsonb)`,
    [loja, caixa1, JSON.stringify({ catalogo: Number.MAX_SAFE_INTEGER })],
  );
}, 180_000);

afterAll(async () => {
  // A cópia do "backup" só sobra se o teste parou antes da restauração; com ela, a role da empresa não sai.
  if (emp) {
    await consultar('postgres', `drop database if exists "${emp.nomeBanco}_copia" with (force)`);
    await consultar('postgres', `drop database if exists "${emp.nomeBanco}_copia2" with (force)`);
    await consultar('postgres', `drop database if exists "${emp.nomeBanco}_copia3" with (force)`);
  }
  await amb?.fechar();
});

describe('db:pos-restauracao (F3-B71; SYNC 6.3, 22.5)', () => {
  it('banco restaurado de dias antes: a nuvem volta acima do cursor do caixa, sem mudar dado, e o caixa recebe tudo', async () => {
    const banco = emp.nomeBanco;
    // O que o backup tem: vales e status de venda dentro e fora da janela de 90 dias, vendas e vales numerados e o
    // contador informado pelo terminal no heartbeat.
    await consultar(
      banco,
      `insert into vales (codigo, tipo, loja_emissao_id, valor_original, saldo, status, validade, origem_tipo, emitido_em,
                          emitido_por_id, atualizado_em)
       values ($1, 'vale_compra', $3, '20.00', '20.00', 'ativo', current_date + 30, 'manual', now(), $4, now()),
              ($2, 'vale_compra', $3, '10.00', '0.00', 'utilizado', current_date - 200, 'manual',
               now() - interval '220 days', $4, now() - interval '200 days'),
              ($5, 'vale_compra', $3, '5.00', '5.00', 'ativo', current_date + 30, 'manual', now(), $4, now()),
              ($6, 'vale_compra', $3, '1.00', '1.00', 'ativo', current_date + 30, 'manual', now(), $4, now())`,
      [
        montarCodigoVale(1, 1, 7),
        montarCodigoVale(1, 1, 3),
        loja,
        admin,
        montarCodigoVale(1, 2, 9),
        // O vale de um terminal com defeito, com o sequencial fora da margem: entrou na nuvem, mas não move a numeração
        // (decisão 212), nem aqui.
        montarCodigoVale(1, 2, 9_999_998),
      ],
    );
    const vendaNoCaixa = async (numero: number, dias: number, numeroCaixa = 1) =>
      (
        await consultar<{ id: string }>(
          banco,
          `insert into vendas (numero, numero_exibicao, loja_id, caixa_id, numero_caixa, terminal_id, tipo, status,
                               operador_id, qtd_itens, subtotal_bruto, total, iniciada_em, finalizada_em, dia_operacional)
           values ($1, $7, $2, $3, $8, $4, 'pdv', 'finalizada', $5, 1, '5.00', '5.00',
                   now() - make_interval(days => $6), now() - make_interval(days => $6), current_date - $6::int)
           returning id`,
          [
            numero,
            loja,
            numeroCaixa === 1 ? caixa1 : caixa2,
            terminal,
            admin,
            dias,
            `L01-C0${numeroCaixa}-${numero}`,
            numeroCaixa,
          ],
        )
      )[0]!.id;
    const recente = await vendaNoCaixa(120, 2);
    const antiga = await vendaNoCaixa(80, 150);
    // A venda renumerada (faixa de 9.000.000, T27) não conta para a numeração.
    await vendaNoCaixa(9_000_001, 2);
    // No caixa 02 só o documento sabe o número da venda: nem numeração restaurada nem terminal que o informe.
    await vendaNoCaixa(30, 3, 2);
    await consultar(
      banco,
      `insert into vendas_status_pdv (id, caixa_id, terminal_id, status, status_fiscal, devolucao, atualizado_em)
       values ($1, $3, $4, 'cancelada', 'nao_aplicavel', 'nenhuma', now()),
              ($2, $3, $4, 'cancelada', 'nao_aplicavel', 'nenhuma', now() - interval '150 days')`,
      [recente, antiga, caixa1, terminal],
    );
    await consultar(
      banco,
      `insert into numeracoes (tipo, loja_id, caixa_id, ultimo_numero, dono)
       values ('venda', $1, $2, 100, 'terminal'), ('vale', $1, $2, 50, 'terminal'),
              ('venda', $1, $3, 5, 'nuvem'), ('vale', $1, $3, 40, 'nuvem')
       on conflict (tipo, loja_id, caixa_id, modelo, serie, ambiente) where excluido_em is null
       do update set ultimo_numero = excluded.ultimo_numero`,
      [loja, caixa1, caixa0],
    );
    await consultar(banco, 'update terminais set venda_ultimo_numero = 150 where id = $1', [terminal]);
    // A carga do caixa antes do backup, com o cursor informado no heartbeat.
    const carga = await puxar('catalogo', 0);
    await consultar(banco, 'update terminais set cursor_pull = $2 where id = $1', [
      terminal,
      JSON.stringify({ catalogo: carga.cursor }),
    ]);

    // O backup.
    const copia = `${banco}_copia`;
    await derrubarConexoes(banco);
    await consultar('postgres', `create database "${copia}" template "${banco}"`);
    // O mesmo backup, para restaurar de novo depois (o segundo teste).
    await consultar('postgres', `create database "${copia}2" template "${banco}"`);

    // Dias de trabalho depois do backup: muitas versões e o preço novo, que o caixa puxa; e o vale 41 do caixa 00, que o
    // ERP entregou ao cliente (some com a restauração, mas o papel fica).
    await consultar(banco, "select setval('seq_versao', (select last_value from seq_versao) + 50000)");
    await consultar(banco, "update numeracoes set ultimo_numero = 41 where caixa_id = $1 and tipo = 'vale'", [
      caixa0,
    ]);
    const atual = (await amb.http().get(`/api/produtos/${produto}`).set(bearer())).body;
    const put = await amb
      .http()
      .put(`/api/produtos/${produto}`)
      .set(bearer())
      .send({ ...atual, precoVenda: '6.5000' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const doCaixa = await puxar('catalogo', carga.cursor);
    const cursorCaixa = doCaixa.cursor;
    expect(doCaixa.alteracoes.find((x) => x.linha.id === produto)?.linha.preco_venda).toBe('6.5000');

    // O desastre e a restauração: o banco volta ao backup (o roteiro troca pelo `rename`) e o `migrar-empresas`.
    await derrubarConexoes(banco);
    await consultar('postgres', `drop database "${banco}" with (force)`);
    await consultar('postgres', `alter database "${copia}" rename to "${banco}"`);
    const m = await amb.servicos.migrador.migrarTodas({
      codigos: [emp.codigo],
      posMigracao: posMigracaoSemAdmin(amb.servicos.controle),
    });
    expect(m.falhas).toBe(0);
    // O problema: o teto da nuvem abaixo do cursor do caixa (o caixa grava a marca de ressincronizar).
    const antes = await puxar('catalogo', cursorCaixa);
    expect(antes.teto).toBeLessThan(cursorCaixa);
    const conteudoAntes = await conteudo(banco);
    const valeFora = await consultar<{ versao: string; atualizado_em: Date }>(
      banco,
      'select versao, atualizado_em from vales where codigo = $1',
      [montarCodigoVale(1, 1, 3)],
    );
    const statusFora = await consultar<{ versao: string; atualizado_em: Date }>(
      banco,
      'select versao, atualizado_em from vendas_status_pdv where id = $1',
      [antiga],
    );

    // O comando de verdade: com a API conectada ao banco, recusa sem mudar nada.
    const executar = promisify(execFile);
    const env = {
      ...process.env,
      AMBIENTE: 'teste',
      DATABASE_URL: urlDoBanco(amb.bancoControle),
      LOG_NIVEL: 'silent',
      FILA_TRABALHADOR: 'false',
    };
    const comando = () =>
      executar('pnpm', ['exec', 'tsx', 'src/cli/pos-restauracao.ts', '--empresa', String(emp.codigo)], {
        cwd: PASTA_API,
        env,
        timeout: 180_000,
      });
    const seqRestaurada = Number(await umValor<string>('select last_value::text as v from seq_versao'));
    const segurar = await amb
      .http()
      .get('/sync/pull?fluxo=catalogo&desde=0&limite=1')
      .set(cabecalhos(tokenTerminal));
    expect(segurar.status).toBe(200);
    const recusa = await comando().then(
      () => null,
      (e: { code?: number; stderr?: string }) => e,
    );
    expect(recusa?.code).toBe(1);
    expect(recusa?.stderr).toContain('a API ainda está conectada');
    expect(Number(await umValor<string>('select last_value::text as v from seq_versao'))).toBe(seqRestaurada);

    // Com a API parada, faz.
    await derrubarConexoes(banco);
    const ok = await comando();
    expect(ok.stdout).toContain(`${emp.codigo}: seq_versao ${seqRestaurada} → `);
    // O cursor absurdo do revogado não conta: o maior é o do terminal ativo.
    expect(ok.stdout).toContain(`(maior cursor dos terminais: ${carga.cursor})`);
    expect(ok.stdout).toContain('ressincronizar pedido a 1 terminal(is)');
    expect(ok.stdout).toContain(`caixa 00 de cada loja com a folga de ${SALTO_NUMERACAO_NUVEM}`);
    expect(ok.stdout).toContain('1 documento(s) com o número acima da margem');
    // As marcas da execução no controle (fora do banco restaurado): depois do salto e no fim.
    const marcas = await consultar<{ fase: string }>(
      amb.bancoControle,
      `select depois->>'fase' as fase from auditoria_plataforma
        where empresa_id = $1 and acao = $2 order by criado_em, id`,
      [emp.empresaId, ACAO_POS_RESTAURACAO],
    );
    expect(marcas.map((m) => m.fase)).toEqual(['salto', 'numeracoes', 'concluida']);
    expect(ok.stdout).not.toContain(produto);

    // 1. A sequência acima do maior cursor gravado (o do backup) mais o salto; o do revogado fica de fora.
    const seq = Number(await umValor<string>('select last_value::text as v from seq_versao'));
    expect(seq).toBeGreaterThanOrEqual(Math.max(seqRestaurada, carga.cursor) + SALTO_SEQ_VERSAO);
    expect(seq).toBeLessThan(TETO_SEQ_VERSAO);
    // 2. Toda linha que desce acima do cursor do caixa, fora as da janela de 90 dias; nenhum dado mudou.
    for (const t of TABELAS_DOS_FLUXOS) {
      const n = await umValor<number>(`select count(*)::int as v from "${t}" where versao <= $1`, [
        cursorCaixa,
      ]);
      expect({ t, n }).toEqual({ t, n: t === 'vales' || t === 'vendas_status_pdv' ? 1 : 0 });
    }
    expect(await conteudo(banco)).toEqual(conteudoAntes);
    expect(
      await consultar(banco, 'select versao, atualizado_em from vales where codigo = $1', [
        montarCodigoVale(1, 1, 3),
      ]),
    ).toEqual(valeFora);
    expect(
      await consultar(banco, 'select versao, atualizado_em from vendas_status_pdv where id = $1', [antiga]),
    ).toEqual(statusFora);
    // 3. A numeração nunca menor: venda pelo terminal (150, dentro da margem; o revogado fora dela e a renumerada
    // ignorados), vale do caixa 01 no restaurado (50 > 7), o do caixa 02 criado pelo código do vale (9; o 9.999.998,
    // fora da margem, fica de fora) e a venda do caixa 02 criada pelo maior número gravado nas vendas dele (30). O
    // caixa 00 com a folga acima do restaurado: o vale 41 que o ERP já entregou não sai de novo.
    const numeracoes = await consultar<{
      caixa_id: string;
      tipo: string;
      ultimo_numero: string;
      dono: string;
    }>(
      banco,
      `select caixa_id, tipo, ultimo_numero::text, dono from numeracoes
        where caixa_id in ($1, $2, $3) and tipo in ('venda', 'vale') and excluido_em is null order by caixa_id, tipo`,
      [caixa1, caixa2, caixa0],
    );
    expect(numeracoes).toEqual(
      expect.arrayContaining([
        { caixa_id: caixa1, tipo: 'venda', ultimo_numero: '150', dono: 'terminal' },
        { caixa_id: caixa1, tipo: 'vale', ultimo_numero: '50', dono: 'terminal' },
        { caixa_id: caixa2, tipo: 'vale', ultimo_numero: '9', dono: 'terminal' },
        { caixa_id: caixa2, tipo: 'venda', ultimo_numero: '30', dono: 'terminal' },
        { caixa_id: caixa0, tipo: 'venda', ultimo_numero: String(5 + SALTO_NUMERACAO_NUVEM), dono: 'nuvem' },
        { caixa_id: caixa0, tipo: 'vale', ultimo_numero: String(40 + SALTO_NUMERACAO_NUVEM), dono: 'nuvem' },
      ]),
    );
    expect(numeracoes).toHaveLength(6);
    // 4. O ressincronizar só do terminal que fala com a nuvem.
    const comandos = await consultar<{ terminal_id: string }>(
      banco,
      "select terminal_id from comandos_terminal where tipo = 'ressincronizar' and status = 'pendente'",
    );
    expect(comandos).toEqual([{ terminal_id: terminal }]);

    // O caixa, do cursor dele, recebe o catálogo inteiro com o preço da nuvem restaurada; e o preço que o ERP muda
    // depois chega.
    const depois = await puxar('catalogo', cursorCaixa);
    expect(depois.teto).toBeGreaterThan(cursorCaixa);
    const linha = depois.alteracoes.find((x) => x.linha.id === produto);
    expect(linha?.linha.preco_venda).toBe('5.0000');
    expect(linha!.versao).toBeGreaterThan(cursorCaixa);
    const atual2 = (await amb.http().get(`/api/produtos/${produto}`).set(bearer())).body;
    expect(
      (
        await amb
          .http()
          .put(`/api/produtos/${produto}`)
          .set(bearer())
          .send({ ...atual2, precoVenda: '7.25' })
      ).status,
    ).toBe(200);
    const novo = await puxar('catalogo', depois.cursor);
    expect(novo.alteracoes.find((x) => x.linha.id === produto)?.linha.preco_venda).toBe('7.2500');
    cursorDepoisDaPrimeira = novo.cursor;

    // Repetir é seguro: salta e toca de novo, sem outro comando nem outra numeração, e o dado continua igual.
    const c = await conectar(banco);
    try {
      const conteudoMeio = await conteudo(banco);
      // O caixa 00 ganha a folga de novo em toda execução (uma lacuna de números, nunca um número repetido).
      const r = await posRestauracao(c, { porLote: 7, historico: await historico(), aoRegistrar: registrar });
      expect(r.seqAntes).toBeGreaterThanOrEqual(seq);
      expect(r.seqDepois).toBeGreaterThanOrEqual(r.seqAntes + SALTO_SEQ_VERSAO);
      expect(r.numeracoesAvancadas).toBe(2);
      expect(r.informadosForaDaMargem).toBe(1);
      expect(r.documentosForaDaMargem).toBe(1);
      expect(r.terminaisRessincronizados).toBe(1);
      expect(r.tocadas.vales).toBe(3);
      expect(r.tocadas.vendas_status_pdv).toBe(1);
      expect(r.cursoresIgnorados).toBe(0);
      expect(await conteudo(banco)).toEqual(conteudoMeio);
      // Nada gravado desde o fim da anterior (a mesma seq_versao): só o caixa 00 avança, com mais uma folga (a seq igual
      // não prova que o ERP não numerou: o backup tirado logo depois da execução tem a mesma, terceiro teste).
      const puro = await posRestauracao(c, {
        tabelas: [],
        historico: await historico(),
        aoRegistrar: registrar,
      });
      expect(puro.seqAntes).toBe(r.seqFim);
      expect(puro.numeracoesAvancadas).toBe(2);
      expect(
        await umValor<string>(
          "select ultimo_numero::text as v from numeracoes where caixa_id = $1 and tipo = 'vale' and excluido_em is null",
          [caixa0],
        ),
      ).toBe(String(40 + 3 * SALTO_NUMERACAO_NUVEM));

      // A API que volta no meio (o vigia, ou o operador que pulou o `docker stop`): a conferência repetida antes de
      // cada passo para o comando ali; os passos de antes ficam (repetir é seguro).
      await derrubarConexoesDaApi(banco);
      const passos: string[] = [];
      const parou = await posRestauracao(c, {
        antesDoPasso: async (passo) => {
          passos.push(passo);
          if (passo === 'numeracoes') {
            const r2 = await amb
              .http()
              .get('/sync/pull?fluxo=catalogo&desde=0&limite=1')
              .set(cabecalhos(tokenTerminal));
            expect(r2.status).toBe(200);
          }
          await exigirApiParada(c, banco);
        },
      }).then(
        () => null,
        (e: Error) => e,
      );
      expect(parou?.message).toContain('a API ainda está conectada');
      expect(passos[0]).toBe('seq_versao');
      expect(passos).toContain('toque:produtos');
      expect(passos.at(-1)).toBe('numeracoes');
      await derrubarConexoesDaApi(banco);

      // Um terminal ativo com um cursor absurdo no heartbeat: ignorado e contado; a sequência só salta o de sempre.
      await consultar(banco, 'update terminais set cursor_pull = $2::jsonb where id = $1', [
        terminal,
        JSON.stringify({ catalogo: Number.MAX_SAFE_INTEGER }),
      ]);
      const absurdo = await posRestauracao(c, { tabelas: [] });
      expect(absurdo.cursoresIgnorados).toBe(1);
      expect(absurdo.maiorCursor).toBe(0);
      expect(absurdo.seqDepois).toBe(absurdo.seqAntes + SALTO_SEQ_VERSAO);

      // A sequência perto do maior valor seguro: recusa antes de mudar qualquer coisa.
      const perto = TETO_SEQ_VERSAO - SALTO_SEQ_VERSAO + 1;
      await consultar(banco, "select setval('seq_versao', $1::bigint)", [perto]);
      await expect(posRestauracao(c, { tabelas: [] })).rejects.toThrow('acima do maior valor seguro');
      expect(Number(await umValor<string>('select last_value::text as v from seq_versao'))).toBe(perto);
    } finally {
      await c.end();
    }
    expect(
      await umValor<number>(
        "select count(*)::int as v from comandos_terminal where tipo = 'ressincronizar' and status = 'pendente'",
      ),
    ).toBe(1);
  }, 600_000);

  it('o mesmo backup restaurado de novo: o piso do controle põe a sequência acima do que os caixas já puxaram', async () => {
    const banco = emp.nomeBanco;
    expect(cursorDepoisDaPrimeira).toBeGreaterThan(0);
    const anterior = await historico();
    expect(anterior.piso).toBeGreaterThan(cursorDepoisDaPrimeira);
    // O backup de antes volta (a sequência e os cursores dele são os de antes da 1ª execução).
    await derrubarConexoes(banco);
    await consultar('postgres', `drop database "${banco}" with (force)`);
    await consultar('postgres', `alter database "${banco}_copia2" rename to "${banco}"`);
    const m = await amb.servicos.migrador.migrarTodas({
      codigos: [emp.codigo],
      posMigracao: posMigracaoSemAdmin(amb.servicos.controle),
    });
    expect(m.falhas).toBe(0);
    await derrubarConexoes(banco);
    const c = await conectar(banco);
    try {
      const r = await posRestauracao(c, { historico: anterior, aoRegistrar: registrar });
      expect(r.piso).toBe(anterior.piso);
      // Sem o piso, o salto sairia de novo da sequência do backup, abaixo do cursor do caixa.
      expect(r.seqAntes + SALTO_SEQ_VERSAO).toBeLessThan(cursorDepoisDaPrimeira);
      expect(r.seqDepois).toBeGreaterThanOrEqual(anterior.piso + SALTO_SEQ_VERSAO);
      for (const t of TABELAS_DOS_FLUXOS) {
        const n = await umValor<number>(`select count(*)::int as v from "${t}" where versao <= $1`, [
          cursorDepoisDaPrimeira,
        ]);
        expect({ t, n }).toEqual({ t, n: t === 'vales' || t === 'vendas_status_pdv' ? 1 : 0 });
      }
      // O caixa 00 acima do que as execuções anteriores deixaram (o ERP já usou a folga delas), não só do backup.
      expect(
        Number(
          await umValor<string>(
            "select ultimo_numero::text as v from numeracoes where caixa_id = $1 and tipo = 'vale' and excluido_em is null",
            [caixa0],
          ),
        ),
      ).toBe(40 + 4 * SALTO_NUMERACAO_NUVEM);
      // O caixa, do cursor que tinha, recebe o catálogo da nuvem restaurada de novo.
      const depois = await puxar('catalogo', cursorDepoisDaPrimeira);
      expect(depois.teto).toBeGreaterThan(cursorDepoisDaPrimeira);
      expect(depois.alteracoes.find((x) => x.linha.id === produto)?.linha.preco_venda).toBe('5.0000');
    } finally {
      await c.end();
    }
  }, 300_000);

  it('a execução parada depois das numerações e o backup tirado logo depois de uma concluída: o caixa 00 nunca repete', async () => {
    const banco = emp.nomeBanco;
    const valeDo00 = async () =>
      Number(
        await umValor<string>(
          "select ultimo_numero::text as v from numeracoes where caixa_id = $1 and tipo = 'vale' and excluido_em is null",
          [caixa0],
        ),
      );
    await derrubarConexoes(banco);
    let c = await conectar(banco);
    let seqFim: number;
    try {
      // A API sobe depois das numerações (o comando para antes do ressincronizar): a folga já gravada no banco vale no
      // controle, e o ERP pode numerar acima dela antes de outra execução.
      const parou = await posRestauracao(c, {
        tabelas: [],
        historico: await historico(),
        aoRegistrar: registrar,
        antesDoPasso: async (passo) => {
          if (passo === 'ressincronizar') throw new Error('a API subiu');
        },
      }).then(
        () => null,
        (e: Error) => e,
      );
      expect(parou?.message).toBe('a API subiu');
      const depoisDaParada = await historico();
      expect(depoisDaParada.numeracoesNuvem?.[`${caixa0}:vale`]).toBe(await valeDo00());
      // Uma execução concluída e, logo depois, o backup (nada gravado no meio: a mesma seq_versao do fim dela).
      seqFim = (await posRestauracao(c, { tabelas: [], historico: depoisDaParada, aoRegistrar: registrar }))
        .seqFim;
    } finally {
      await c.end();
    }
    const numeroNoBackup = await valeDo00();
    await derrubarConexoes(banco);
    await consultar('postgres', `create database "${banco}_copia3" template "${banco}"`);
    // O ERP emite três vales do caixa 00 depois do backup (o cliente leva o papel), e o banco se perde.
    await consultar(
      banco,
      "update numeracoes set ultimo_numero = ultimo_numero + 3 where caixa_id = $1 and tipo = 'vale'",
      [caixa0],
    );
    await derrubarConexoes(banco);
    await consultar('postgres', `drop database "${banco}" with (force)`);
    await consultar('postgres', `alter database "${banco}_copia3" rename to "${banco}"`);
    const m = await amb.servicos.migrador.migrarTodas({
      codigos: [emp.codigo],
      posMigracao: posMigracaoSemAdmin(amb.servicos.controle),
    });
    expect(m.falhas).toBe(0);
    await derrubarConexoes(banco);
    c = await conectar(banco);
    try {
      const r = await posRestauracao(c, {
        tabelas: [],
        historico: await historico(),
        aoRegistrar: registrar,
      });
      // A seq_versao restaurada é a do fim da execução anterior, e mesmo assim o 00 salta acima dos vales emitidos.
      expect(r.seqAntes).toBe(seqFim);
      expect(await valeDo00()).toBe(numeroNoBackup + SALTO_NUMERACAO_NUVEM);
      expect(await valeDo00()).toBeGreaterThan(numeroNoBackup + 3);
    } finally {
      await c.end();
    }
  }, 300_000);
});
