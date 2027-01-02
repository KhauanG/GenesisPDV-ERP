/// <reference types="node" />
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  ACAO_AUDITORIA_DESCONHECIDA,
  ACAO_AUDITORIA_ORIGINAL_MAX,
  ACOES_AUDITORIA,
  ACOES_AUDITORIA_FASE3,
  ACOES_AUDITORIA_FASE4,
  ACOES_AUDITORIA_SO_SERVIDOR,
  ehAcaoAuditoria,
  ehAcaoAuditoriaSoServidor,
  MOTIVOS_FALHA_LOGIN,
} from '../enums.js';
import { jcs } from '../jcs.js';
import {
  ativarSchema,
  envelopeErroSyncSchema,
  eventosStatusQuerySchema,
  eventoSchema,
  FLUXOS,
  heartbeatSchema,
  NUMERO_VENDA_MAXIMO,
  VALE_NUMERO_MAXIMO,
  LIMITE_RECUPERAR_MAXIMO,
  MAXIMO_IDS_EVENTOS_STATUS,
  MAXIMO_SEQUENCIAS_LACUNA,
  MAX_RESERVAS_EM_USO_HEARTBEAT,
  payloadAuditoriaRegistrosSchema,
  PROFUNDIDADE_MAXIMA_PAYLOAD,
  profundidadeAte,
  pushSchema,
  recuperarQuerySchema,
  renovarTokenSchema,
  respostaAtivacaoSchema,
  respostaEstadoSchema,
  respostaEventosStatusSchema,
  respostaHeartbeatSchema,
  respostaPullSchema,
  respostaPushSchema,
  respostaRecuperarSchema,
  respostaRenovarTokenSchema,
  respostaSaldosOutrasLojasSchema,
  saldosOutrasLojasQuerySchema,
} from './contratos.js';
import {
  buscaVendasQuerySchema,
  codigoOrcamentoParamSchema,
  codigoValeParamSchema,
  creditoPessoaQuerySchema,
  mascararDocumento,
  MOTIVOS_CREDITO_BLOQUEADO,
  RESERVA_CREDITO_TTL_MINUTOS,
  RESERVA_VALE_TTL_MINUTOS,
  reservarCreditoSchema,
  reservarValeSchema,
  respostaBuscaVendasSchema,
  respostaConsultaCreditoSchema,
  respostaConsultaValeSchema,
  respostaEstadoVendaSchema,
  respostaOrcamentoOnlineSchema,
  respostaReservaCreditoSchema,
  respostaReservaValeSchema,
} from './consultas-online.js';
import { chavesDescartadas, lerFixtureSync as ler, pastaFixturesSync as pasta } from './fixtures.teste.js';

/**
 * Suíte de contrato do sync (SYNC 17): as mesmas fixtures passam aqui pelo zod e, no PDV, pelos records C#
 * (`GenesisPDV.Sync.Tests/ContratosTests.cs`, ida e volta + `payload_sha256` recalculado).
 */

const SCHEMAS: Record<string, z.ZodType> = {
  'ativar.requisicao.json': ativarSchema,
  'ativar.resposta.json': respostaAtivacaoSchema,
  'estado.resposta.json': respostaEstadoSchema,
  'pull.catalogo.resposta.json': respostaPullSchema,
  'push.auditoria.requisicao.json': pushSchema,
  'push.auditoria.resposta.json': respostaPushSchema,
  'push.lacuna.requisicao.json': pushSchema,
  'push.recuperar_lacuna.requisicao.json': pushSchema,
  'push.lacuna.resposta.json': respostaPushSchema,
  'heartbeat.requisicao.json': heartbeatSchema,
  'heartbeat.resposta.json': respostaHeartbeatSchema,
  'eventos-status.resposta.json': respostaEventosStatusSchema,
  'recuperar.resposta.json': respostaRecuperarSchema,
  'saldos-outras-lojas.resposta.json': respostaSaldosOutrasLojasSchema,
  'orcamento.consulta.resposta.json': respostaOrcamentoOnlineSchema,
  'vale.consulta.resposta.json': respostaConsultaValeSchema,
  'vale.reserva.requisicao.json': reservarValeSchema,
  'vale.reserva.resposta.json': respostaReservaValeSchema,
  'venda.estado.resposta.json': respostaEstadoVendaSchema,
  'vendas.busca.resposta.json': respostaBuscaVendasSchema,
  'token.renovar.requisicao.json': renovarTokenSchema,
  'token.renovar.resposta.json': respostaRenovarTokenSchema,
  'auditoria.registros.payload.json': payloadAuditoriaRegistrosSchema,
};

/**
 * Requisições passam por `z.object` tolerante (a API ignora campo desconhecido): sem esta conferência, uma chave com
 * nome errado na fixture (e no record C#, que concorda com ela) passaria nos dois lados e sumiria no envio real.
 */
const REQUISICOES = [
  'ativar.requisicao.json',
  'push.auditoria.requisicao.json',
  'push.lacuna.requisicao.json',
  'push.recuperar_lacuna.requisicao.json',
  'heartbeat.requisicao.json',
  'token.renovar.requisicao.json',
  'auditoria.registros.payload.json',
  'vale.reserva.requisicao.json',
];

describe('fixtures do protocolo de sincronização', () => {
  it('toda fixture da pasta tem schema (nenhuma fica sem teste)', () => {
    // `erros.json` tem teste próprio abaixo; `argon2.vetores.json` é conferido pela API (senhas.spec) e pelo PDV; os
    // payloads de evento (`*.payload.json`) e `eventos.conferencias.json` ficam com `eventos.spec.ts`, salvo o payload
    // da auditoria, que é da Fase 0 e só passa por aqui; `caixa.apuracao.vetores.json` é do `vendas.spec.ts`, do
    // teste de integração das consultas (API) e do `ApuracaoVetoresTests` (PDV); `vale.codigo.vetores.json` é do
    // `vales.spec.ts` e do `CodigoValeVetoresTests` (PDV); `atalhos.teclas.vetores.json` é do `cadastros.spec.ts` e do
    // `MapaAtalhosTests` (PDV); `lote.texto.vetores.json` é do `estoque.spec.ts` e do `LoteTests` (PDV; F3-B20);
    // `cracha.vetores.json` é do `cracha.spec.ts` e do `CrachaTests` (PDV; F3-B27); `orcamento.termico.vetores.json` é
    // do `templates-termico.spec.ts` e do `TemplateTermicoVetoresTests` (PDV; F3-B76).
    const arquivos = readdirSync(pasta).filter(
      (f) => f.endsWith('.json') && (!f.endsWith('.payload.json') || f in SCHEMAS),
    );
    expect(arquivos.sort()).toEqual(
      [
        ...Object.keys(SCHEMAS),
        'erros.json',
        'argon2.vetores.json',
        'eventos.conferencias.json',
        'caixa.apuracao.vetores.json',
        'vale.codigo.vetores.json',
        'atalhos.teclas.vetores.json',
        'lote.texto.vetores.json',
        'cracha.vetores.json',
        'orcamento.termico.vetores.json',
      ].sort(),
    );
  });

  it.each(Object.entries(SCHEMAS))('%s passa pelo schema', (nome, schema) => {
    const r = schema.safeParse(ler(nome));
    expect(r.error?.issues ?? []).toEqual([]);
  });

  it.each(REQUISICOES)('%s: nenhuma chave da fixture é descartada pelo schema', (nome) => {
    const fixture = ler(nome);
    const r = SCHEMAS[nome]!.parse(fixture);
    expect(chavesDescartadas(fixture, r)).toEqual([]);
    // Os eventos do push passam pelo envelope à parte (`eventos` é `unknown[]` no lote).
    if (nome.startsWith('push.')) {
      for (const ev of (fixture as { eventos: unknown[] }).eventos) {
        expect(chavesDescartadas(ev, eventoSchema.parse(ev))).toEqual([]);
      }
    }
  });

  it('push com lacuna (SYNC 8.6): só a declaração vai sem eventos; faixa válida; declarar e recuperar não vão juntos', () => {
    const declarar = pushSchema.parse(ler('push.lacuna.requisicao.json'));
    expect(declarar.eventos).toEqual([]);
    expect(declarar.declarar_lacuna).toMatchObject({ de: 1048, ate: 1049, motivo: 'banco_local_perdido' });
    const recuperar = pushSchema.parse(ler('push.recuperar_lacuna.requisicao.json'));
    // A recuperação é da faixa declarada na outra fixture, e os eventos são os que a resposta devolveu como
    // `lacuna_recuperavel` no envio anterior, sem a liberação (outro lote).
    expect(recuperar.recuperar_lacuna).toMatchObject({ de: 1048, ate: 1049 });
    const achados = recuperar.eventos.map((e) => eventoSchema.parse(e));
    expect(achados.map((e) => e.sequencia)).toEqual([1048, 1049]);
    const base = ler('push.lacuna.requisicao.json') as Record<string, unknown>;
    const faixa = base.declarar_lacuna as Record<string, unknown>;
    const { declarar_lacuna: _d, ...semDeclaracao } = base;
    expect(pushSchema.safeParse(semDeclaracao).success).toBe(false);
    expect(pushSchema.safeParse({ ...base, declarar_lacuna: { ...faixa, ate: 1047 } }).success).toBe(false);
    expect(
      pushSchema.safeParse({
        ...base,
        declarar_lacuna: { ...faixa, ate: 1048 + MAXIMO_SEQUENCIAS_LACUNA },
      }).success,
    ).toBe(false);
    expect(pushSchema.safeParse({ ...base, declarar_lacuna: { ...faixa, motivo: 'qualquer' } }).success).toBe(
      false,
    );
    expect(pushSchema.safeParse({ ...base, recuperar_lacuna: recuperar.recuperar_lacuna }).success).toBe(
      false,
    );
    const resposta = respostaPushSchema.parse(ler('push.lacuna.resposta.json'));
    expect(resposta.resultados.map((r) => r.status)).toEqual(['lacuna_recuperavel', 'nao_processado']);
    expect(resposta.resultados[0]!.resultado).toEqual({ lacuna: { de: 1048, ate: 1049 } });
    expect(resposta.lote_id).not.toBe(recuperar.lote_id);
    expect(resposta.resultados.map((r) => [r.evento_id, r.sequencia])).toEqual(
      achados.map((e) => [e.evento_id, e.sequencia]),
    );
  });

  it('heartbeat: o contador de venda vai até o que cabe no número exibido; o de vale, até os 7 dígitos do código', () => {
    const hb = ler('heartbeat.requisicao.json') as Record<string, unknown>;
    for (const [campo, maximo] of [
      ['venda_ultimo_numero', NUMERO_VENDA_MAXIMO],
      ['vale_ultimo_numero', VALE_NUMERO_MAXIMO],
    ] as const) {
      expect(heartbeatSchema.safeParse({ ...hb, [campo]: maximo }).success).toBe(true);
      expect(heartbeatSchema.safeParse({ ...hb, [campo]: maximo + 1 }).success).toBe(false);
      expect(heartbeatSchema.safeParse({ ...hb, [campo]: -1 }).success).toBe(false);
      expect(heartbeatSchema.safeParse({ ...hb, [campo]: null }).success).toBe(true);
    }
    expect(heartbeatSchema.safeParse({ ...hb, vale_ultimo_numero: 10_000_000 }).success).toBe(false);
    expect(`L99-C99-${NUMERO_VENDA_MAXIMO}`).toHaveLength(20);
    // `VC` + loja 2 + caixa 2 + sequencial 7 + DV (SYNC 13.4; `ck_vales_codigo ^VC[0-9]{12}$`).
    expect(`VC9999${VALE_NUMERO_MAXIMO}0`).toMatch(/^VC[0-9]{12}$/);
  });

  it('heartbeat: reservas_credito_em_uso (F4-B23b) é opcional como a do vale, com o mesmo máximo', () => {
    const hb = ler('heartbeat.requisicao.json') as Record<string, unknown>;
    // O caixa instalado não manda o campo: a lista vazia.
    const { reservas_credito_em_uso: _ausente, ...semCampo } = hb;
    expect(heartbeatSchema.parse(semCampo).reservas_credito_em_uso).toEqual([]);
    const ids = (n: number) =>
      Array.from({ length: n }, (_, i) => `0190a5b2-0000-7000-8000-${String(i).padStart(12, '0')}`);
    expect(
      heartbeatSchema.parse({ ...hb, reservas_credito_em_uso: ids(MAX_RESERVAS_EM_USO_HEARTBEAT) })
        .reservas_credito_em_uso,
    ).toHaveLength(MAX_RESERVAS_EM_USO_HEARTBEAT);
    expect(
      heartbeatSchema.safeParse({ ...hb, reservas_credito_em_uso: ids(MAX_RESERVAS_EM_USO_HEARTBEAT + 1) })
        .success,
    ).toBe(false);
    expect(heartbeatSchema.safeParse({ ...hb, reservas_credito_em_uso: ['nao-e-uuid'] }).success).toBe(false);
  });

  it('chave com nome errado numa requisição é apontada (o zod só a descartaria)', () => {
    const hb = ler('heartbeat.requisicao.json') as Record<string, unknown>;
    const errado = { ...hb, nfce_contingencia_mais_antiga: hb.nfce_contingencia_mais_antiga_em };
    expect(heartbeatSchema.safeParse(errado).success).toBe(true);
    expect(chavesDescartadas(errado, heartbeatSchema.parse(errado))).toEqual([
      'nfce_contingencia_mais_antiga',
    ]);
  });

  it('ativar: o código é normalizado (sem hífen, maiúsculo) e a resposta lista os fluxos na ordem da carga', () => {
    expect(ativarSchema.parse(ler('ativar.requisicao.json')).codigo_ativacao).toBe('K7QM2XRD');
    expect(respostaAtivacaoSchema.parse(ler('ativar.resposta.json')).fluxos).toEqual([...FLUXOS]);
  });

  it('push: cada evento passa pelo envelope e o payload_sha256 é o SHA-256 do JCS do payload', () => {
    const lote = pushSchema.parse(ler('push.auditoria.requisicao.json'));
    expect(lote.eventos.length).toBeGreaterThan(0);
    for (const bruto of lote.eventos) {
      const ev = eventoSchema.parse(bruto);
      expect(ev.terminal_id).toBe(lote.terminal_id);
      expect(createHash('sha256').update(jcs(ev.payload), 'utf8').digest('hex')).toBe(ev.payload_sha256);
    }
  });

  it('push: o payload aninha até 32 níveis; acima, o envelope é recusado sem percorrer o payload recursivamente', () => {
    const bruto = pushSchema.parse(ler('push.auditoria.requisicao.json')).eventos[0] as Record<
      string,
      unknown
    >;
    /** Payload com `n` níveis de objeto/lista (o próprio payload é o primeiro). */
    const aninhado = (n: number) => {
      let v: unknown = { fim: true };
      for (let i = 1; i < n - 1; i++) v = [v];
      return { registros: v };
    };
    expect(profundidadeAte(aninhado(PROFUNDIDADE_MAXIMA_PAYLOAD), PROFUNDIDADE_MAXIMA_PAYLOAD)).toBe(true);
    expect(profundidadeAte(aninhado(PROFUNDIDADE_MAXIMA_PAYLOAD + 1), PROFUNDIDADE_MAXIMA_PAYLOAD)).toBe(
      false,
    );
    expect(profundidadeAte({ a: 1, b: 'x', c: null }, 1)).toBe(true);
    expect(eventoSchema.safeParse({ ...bruto, payload: aninhado(PROFUNDIDADE_MAXIMA_PAYLOAD) }).success).toBe(
      true,
    );
    const fundo = eventoSchema.safeParse({ ...bruto, payload: aninhado(PROFUNDIDADE_MAXIMA_PAYLOAD + 1) });
    expect(fundo.error?.issues.map((i) => i.path.join('.'))).toEqual(['payload']);
    // Cem mil níveis: a conferência termina (sem recursão) e recusa.
    expect(eventoSchema.safeParse({ ...bruto, payload: aninhado(100_000) }).success).toBe(false);
  });

  it('pull: a página traz um tombstone (excluido_em preenchido) e decimais em texto', () => {
    const pagina = respostaPullSchema.parse(ler('pull.catalogo.resposta.json'));
    expect(pagina.alteracoes.some((a) => typeof a.linha.excluido_em === 'string')).toBe(true);
    const produto = pagina.alteracoes.find((a) => a.tabela === 'produtos')!.linha;
    expect(produto.preco_venda).toBe('4.9900');
    expect(produto).not.toHaveProperty('preco_custo');
    // Página não cortada termina no teto (SYNC 6.4): é o que deixa a carga inicial acabar.
    expect(pagina.tem_mais).toBe(false);
    expect(pagina.novo_cursor).toBe(pagina.cursor_teto);
  });

  it('erros: todo caso usa o envelope { erro: { codigo, mensagem, detalhes, requisicao_id } }', () => {
    const { casos } = ler('erros.json') as {
      casos: Array<{
        descricao: string;
        status: number;
        corpo: unknown;
        cabecalhos?: Record<string, string>;
      }>;
    };
    expect(casos.length).toBeGreaterThan(0);
    for (const c of casos) {
      const r = envelopeErroSyncSchema.safeParse(c.corpo);
      expect({ caso: c.descricao, issues: r.error?.issues ?? [] }).toEqual({ caso: c.descricao, issues: [] });
      expect(c.status).toBeGreaterThanOrEqual(400);
      // Só os cabeçalhos que o cliente lê (o PDV expõe o Retry-After no `ErroSyncException.RepetirApos`).
      for (const [nome, valor] of Object.entries(c.cabecalhos ?? {})) {
        expect(nome).toBe('Retry-After');
        expect(valor).toMatch(/^\d+$/);
      }
    }
    expect(casos.some((c) => c.cabecalhos?.['Retry-After'])).toBe(true);
  });

  it('auditoria.registros: o que o PDV grava (login offline, ativação) está no catálogo da API', () => {
    // Ação fora de ACOES_AUDITORIA recusa o evento inteiro (PAYLOAD_INVALIDO) e leva junto o lote do caixa.
    const p = payloadAuditoriaRegistrosSchema.parse(ler('auditoria.registros.payload.json'));
    expect(p.registros.filter((r) => !ehAcaoAuditoria(r.acao)).map((r) => r.acao)).toEqual([]);
    expect(p.registros.map((r) => r.acao)).toContain('hash_fora_dos_limites');
    // As ações que só o servidor grava são do catálogo, e nenhuma é das que o PDV grava (o push as recusa).
    expect(ACOES_AUDITORIA_SO_SERVIDOR.every((a) => ehAcaoAuditoria(a))).toBe(true);
    expect(p.registros.filter((r) => ehAcaoAuditoriaSoServidor(r.acao)).map((r) => r.acao)).toEqual([]);
    expect(ehAcaoAuditoriaSoServidor('terminal_ativado')).toBe(false);
    expect(ehAcaoAuditoriaSoServidor('terminal_revogado')).toBe(true);
    // As recusas próprias do caixa (PDV 7.2) também valem em `historico_logins` (check da migração 0009).
    const motivos = p.logins.map((l) => l.motivo_falha).filter((m) => m != null);
    expect(motivos).toEqual(expect.arrayContaining(['sem_acesso_pdv', 'totem', 'hash_fora_dos_limites']));
    expect(motivos.every((m) => (MOTIVOS_FALHA_LOGIN as readonly string[]).includes(m))).toBe(true);
    const comAcaoForaDoCatalogo = { registros: [{ ...p.registros[0], acao: 'acao_inventada' }] };
    expect(
      ehAcaoAuditoria(payloadAuditoriaRegistrosSchema.parse(comAcaoForaDoCatalogo).registros[0]!.acao),
    ).toBe(false);
    // Fase 3 (F3-B3) e Fase 4 (F4-B21): as ações novas do caixa já são aceitas pela nuvem, antes de qualquer PDV que as
    // grave, e nenhuma é reservada ao servidor (o push recusaria o lote do caixa que a trouxesse).
    expect(ACOES_AUDITORIA_FASE4).toEqual([
      'limite_credito_liberado',
      'senha_cliente_bloqueada',
      'recebimento_crediario_cancelado',
    ]);
    for (const a of [...ACOES_AUDITORIA_FASE3, ...ACOES_AUDITORIA_FASE4]) {
      expect(ehAcaoAuditoria(a), a).toBe(true);
      expect(ehAcaoAuditoriaSoServidor(a), a).toBe(false);
      expect(a.length, a).toBeLessThanOrEqual(40);
      expect(
        payloadAuditoriaRegistrosSchema.safeParse({ registros: [{ ...p.registros[0], acao: a }] }).success,
        a,
      ).toBe(true);
    }
    expect(new Set(ACOES_AUDITORIA).size).toBe(ACOES_AUDITORIA.length);
    // F3-B4: a ação que a nuvem não conhece vira `acao_desconhecida` (só o servidor a grava), e o lote aceita a ação
    // original até 64 caracteres; as do catálogo cabem nos 40 da coluna.
    expect(ehAcaoAuditoria(ACAO_AUDITORIA_DESCONHECIDA)).toBe(true);
    expect(ehAcaoAuditoriaSoServidor(ACAO_AUDITORIA_DESCONHECIDA)).toBe(true);
    expect(ACOES_AUDITORIA.every((a) => a.length <= 40)).toBe(true);
    const comAcao = (acao: string) =>
      payloadAuditoriaRegistrosSchema.safeParse({ registros: [{ ...p.registros[0], acao }] }).success;
    expect([comAcao('a'.repeat(ACAO_AUDITORIA_ORIGINAL_MAX)), comAcao('a'.repeat(65))]).toEqual([
      true,
      false,
    ]);
    const motivoInventado = { logins: [{ ...p.logins[0], motivo_falha: 'motivo_inventado' }] };
    expect(payloadAuditoriaRegistrosSchema.safeParse(motivoInventado).success).toBe(false);
  });

  it('eventos-status: ids por vírgula ou repetidos, sem repetição, de 1 a 200; erro e retido trazem o erro', () => {
    const a = '01a18771-4e5f-7061-8273-8d9e0f1a2b3c';
    const b = '01a18772-5f60-7172-9384-9e0f1a2b3c4d';
    expect(eventosStatusQuerySchema.parse({ ids: `${a}, ${b.toUpperCase()},${a}` }).ids).toEqual([a, b]);
    expect(eventosStatusQuerySchema.parse({ ids: [a, `${b},${a}`] }).ids).toEqual([a, b]);
    expect(eventosStatusQuerySchema.safeParse({}).success).toBe(false);
    expect(eventosStatusQuerySchema.safeParse({ ids: '' }).success).toBe(false);
    expect(eventosStatusQuerySchema.safeParse({ ids: `${a},nao-e-uuid` }).success).toBe(false);
    const muitos = Array.from(
      { length: MAXIMO_IDS_EVENTOS_STATUS + 1 },
      (_, i) => `01a18771-4e5f-7061-8273-${String(i).padStart(12, '0')}`,
    );
    expect(eventosStatusQuerySchema.safeParse({ ids: muitos.slice(0, -1).join(',') }).success).toBe(true);
    expect(eventosStatusQuerySchema.safeParse({ ids: muitos.join(',') }).success).toBe(false);
    const r = respostaEventosStatusSchema.parse(ler('eventos-status.resposta.json'));
    expect(r.eventos.map((e) => e.status)).toEqual(['aplicado', 'descartado', 'erro', 'retido']);
    expect(r.eventos.filter((e) => e.erro).map((e) => e.status)).toEqual(['erro', 'retido']);
  });

  it('recuperar: desde_sequencia obrigatório, limite de 1 a 200 (padrão 50); placeholder marcado e payload anulado nulo', () => {
    expect(recuperarQuerySchema.parse({ desde_sequencia: '1020' })).toEqual({
      desde_sequencia: 1020,
      limite: 50,
    });
    expect(recuperarQuerySchema.parse({ desde_sequencia: '0', limite: '200' }).limite).toBe(
      LIMITE_RECUPERAR_MAXIMO,
    );
    expect(recuperarQuerySchema.safeParse({}).success).toBe(false);
    expect(recuperarQuerySchema.safeParse({ desde_sequencia: '-1' }).success).toBe(false);
    expect(recuperarQuerySchema.safeParse({ desde_sequencia: '1', limite: '201' }).success).toBe(false);
    expect(recuperarQuerySchema.safeParse({ desde_sequencia: '1', limite: '0' }).success).toBe(false);
    const r = respostaRecuperarSchema.parse(ler('recuperar.resposta.json'));
    expect(r.eventos.map((e) => e.envelope.sequencia)).toEqual([1021, 1022, 1023, 1024]);
    expect(r.eventos.filter((e) => e.lacuna).map((e) => e.envelope.tipo)).toEqual(['terminal.lacuna']);
    expect(r.eventos.filter((e) => e.envelope.payload === null).map((e) => e.status)).toEqual(['descartado']);
    expect(r.eventos.filter((e) => e.erro).map((e) => e.status)).toEqual(['erro']);
    for (const { envelope } of r.eventos.filter((e) => e.envelope.payload !== null)) {
      expect(createHash('sha256').update(jcs(envelope.payload), 'utf8').digest('hex')).toBe(
        envelope.payload_sha256,
      );
    }
    const item = (ler('recuperar.resposta.json') as { eventos: Array<Record<string, unknown>> }).eventos[0]!;
    expect(
      respostaRecuperarSchema.safeParse({
        ...r,
        eventos: [{ ...item, envelope: { ...(item.envelope as object), x: 1 } }],
      }).success,
    ).toBe(false);
  });

  it('saldos de outras lojas (F2-B35): produto_id uuid; só quantidade (sem custo), com sinal e 3 casas', () => {
    expect(
      saldosOutrasLojasQuerySchema.parse({ produto_id: ' 01A18753-1A2B-7C3D-8E4F-5A6B7C8D9E01 ' }),
    ).toEqual({
      produto_id: '01a18753-1a2b-7c3d-8e4f-5a6b7c8d9e01',
    });
    expect(saldosOutrasLojasQuerySchema.safeParse({}).success).toBe(false);
    expect(saldosOutrasLojasQuerySchema.safeParse({ produto_id: '0123' }).success).toBe(false);
    const r = respostaSaldosOutrasLojasSchema.parse(ler('saldos-outras-lojas.resposta.json'));
    expect(r.locais.map((l) => [l.tipo, l.loja_codigo, l.loja_do_terminal])).toEqual([
      ['loja', 1, true],
      ['loja', 2, false],
      ['deposito', null, false],
    ]);
    const local = r.locais[0]!;
    for (const ruim of [{ custo_medio: '1.0000' }, { quantidade: '1.5' }, { quantidade: '1' }]) {
      expect(
        respostaSaldosOutrasLojasSchema.safeParse({ ...r, locais: [{ ...local, ...ruim }] }).success,
      ).toBe(false);
    }
  });

  it('consulta e reserva online do orçamento (F3-B60): o código com ou sem ORC, a reserva vigente na resposta', () => {
    expect(codigoOrcamentoParamSchema.parse('ORC00321')).toBe(321);
    expect(codigoOrcamentoParamSchema.parse(' orc321 ')).toBe(321);
    expect(codigoOrcamentoParamSchema.parse('321')).toBe(321);
    for (const ruim of ['', 'ORC', '0', 'ORC-321', '32a', '2147483648', 'VC010200000080']) {
      expect(codigoOrcamentoParamSchema.safeParse(ruim).success, ruim).toBe(false);
    }
    // A fixture do caixa chega com o cliente do PDV (F3-B63); aqui a forma da resposta.
    const resposta = {
      agora_servidor: '2026-11-01T13:00:00.000Z',
      id: '01a18770-2398-7803-b8cd-a88b436d76e2',
      codigo: 321,
      status: 'aberto',
      ativo: true,
      excluido: false,
      data: '2026-10-29',
      dias_validade: 15,
      valido_ate: '2026-11-13',
      vencido: false,
      venda_id: null,
      convertido_em: null,
      reserva: { propria: true, numero_caixa: 1, reservado_ate: '2026-11-01T15:00:00.000Z' },
      versao: 1234,
    };
    expect(respostaOrcamentoOnlineSchema.parse(resposta)).toEqual(resposta);
    expect(respostaOrcamentoOnlineSchema.safeParse({ ...resposta, reserva: null }).success).toBe(true);
    // Nada além do que decide a importação (o terminal da reserva não sai, só o número do caixa).
    expect(respostaOrcamentoOnlineSchema.safeParse({ ...resposta, itens: [] }).success).toBe(false);
    expect(
      respostaOrcamentoOnlineSchema.safeParse({
        ...resposta,
        reserva: { ...resposta.reserva, terminal_id: resposta.id },
      }).success,
    ).toBe(false);
    expect(respostaOrcamentoOnlineSchema.safeParse({ ...resposta, status: 'vencido' }).success).toBe(false);
  });

  it('consultas online de vale e venda (F3-B45): o código pelo DV, a reserva, o resumo nunca na resposta', () => {
    expect(codigoValeParamSchema.parse(' vc010200000080\n')).toBe('VC010200000080');
    expect(codigoValeParamSchema.safeParse('VC010200000081').success).toBe(false);
    expect(codigoValeParamSchema.safeParse('VC01020000008').success).toBe(false);
    const pedido = ler('vale.reserva.requisicao.json') as Record<string, unknown>;
    expect(reservarValeSchema.parse({ ...pedido, conferencia: undefined }).conferencia).toBeUndefined();
    for (const ruim of [
      { valor: '0.00' },
      { valor: '3' },
      { valor: 3 },
      { conferencia: '427' },
      { conferencia: '04a7' },
    ]) {
      expect(reservarValeSchema.safeParse({ ...pedido, ...ruim }).success, JSON.stringify(ruim)).toBe(false);
    }
    const vale = respostaConsultaValeSchema.parse(ler('vale.consulta.resposta.json'));
    expect(respostaConsultaValeSchema.safeParse({ ...vale, conferencia_hash: 'x' }).success).toBe(false);
    expect(respostaConsultaValeSchema.safeParse({ ...vale, disponivel: '-1.00' }).success).toBe(false);
    // O saldo pode ficar negativo (D89); o disponível, não.
    expect(
      respostaConsultaValeSchema.safeParse({ ...vale, saldo: '-1.50', disponivel: '0.00' }).success,
    ).toBe(true);
  });

  it('consulta e reserva de crédito online (F4-B23): o pedido do vale sem a conferência, a forma opcional, o disponível sem sinal', () => {
    const pedido = {
      venda_id: '01A1878F-BFB9-7958-8CD6-20C20EA2622B',
      pagamento_venda_id: '01a1878f-bfb9-7958-8cd6-20c20ea2622c',
      valor: '150.00',
    };
    expect(reservarCreditoSchema.parse(pedido)).toEqual({
      ...pedido,
      venda_id: '01a1878f-bfb9-7958-8cd6-20c20ea2622b',
    });
    const forma = '01a1878f-bfb9-7958-8cd6-20c20ea2622d';
    expect(reservarCreditoSchema.parse({ ...pedido, forma_pagamento_id: forma }).forma_pagamento_id).toBe(
      forma,
    );
    expect(
      reservarCreditoSchema.parse({ ...pedido, forma_pagamento_id: null }).forma_pagamento_id,
    ).toBeNull();
    for (const ruim of [
      { valor: '0.00' },
      { valor: '-1.00' },
      { valor: '1.5' },
      { valor: 150 },
      { venda_id: 'x' },
      { pagamento_venda_id: undefined },
      { forma_pagamento_id: 'dinheiro' },
    ]) {
      expect(reservarCreditoSchema.safeParse({ ...pedido, ...ruim }).success, JSON.stringify(ruim)).toBe(
        false,
      );
    }
    expect(creditoPessoaQuerySchema.parse({})).toEqual({});
    expect(creditoPessoaQuerySchema.parse({ pagamento_venda_id: pedido.venda_id }).pagamento_venda_id).toBe(
      '01a1878f-bfb9-7958-8cd6-20c20ea2622b',
    );
    expect(creditoPessoaQuerySchema.safeParse({ pagamento_venda_id: '1' }).success).toBe(false);

    const consulta = {
      agora_servidor: '2027-01-02T12:00:00.000Z',
      pessoa_id: '01a1878f-bfb9-7958-8cd6-20c20ea2622e',
      limite: '500.00',
      limite_proprio: true,
      saldo_aberto: '620.00',
      reservado: '0.00',
      disponivel: '0.00',
      saldo_vencido: '120.00',
      maior_atraso_dias: 12,
      atraso: 31,
      dias_bloqueio_atraso: 30,
      bloqueada: true,
      motivo_bloqueio: 'atraso',
      calculado_em: '2026-12-14T07:43:00.000Z',
      versao: 812,
    };
    expect(respostaConsultaCreditoSchema.parse(consulta)).toEqual(consulta);
    // A pessoa sem a linha do saldo: zeros, o `calculado_em` e a versão nulos, sem bloqueio.
    expect(
      respostaConsultaCreditoSchema.safeParse({
        ...consulta,
        saldo_aberto: '0.00',
        saldo_vencido: '0.00',
        maior_atraso_dias: 0,
        atraso: 0,
        bloqueada: false,
        motivo_bloqueio: null,
        calculado_em: null,
        versao: null,
      }).success,
    ).toBe(true);
    // Acima do limite o disponível fica em zero (nunca negativo); nada além do contrato; o motivo do catálogo.
    expect(respostaConsultaCreditoSchema.safeParse({ ...consulta, disponivel: '-120.00' }).success).toBe(
      false,
    );
    expect(respostaConsultaCreditoSchema.safeParse({ ...consulta, senha_hash: 'x' }).success).toBe(false);
    expect(respostaConsultaCreditoSchema.safeParse({ ...consulta, motivo_bloqueio: 'limite' }).success).toBe(
      false,
    );
    expect(MOTIVOS_CREDITO_BLOQUEADO).toEqual(['inativa', 'manual', 'atraso', 'nao_funcionario']);

    const reserva = {
      reserva_id: '01a1878f-bfb9-7958-8cd6-20c20ea2622f',
      pessoa_id: consulta.pessoa_id,
      venda_id: pedido.pagamento_venda_id,
      pagamento_venda_id: pedido.pagamento_venda_id,
      valor: '150.00',
      status: 'ativa',
      expira_em: '2027-01-02T12:10:00.000Z',
      em_uso_desde: null,
      limite: '500.00',
      saldo_aberto: '200.00',
      reservado: '150.00',
      disponivel: '150.00',
    };
    expect(respostaReservaCreditoSchema.parse(reserva)).toEqual(reserva);
    expect(respostaReservaCreditoSchema.safeParse({ ...reserva, status: 'em_uso' }).success).toBe(false);
    expect(
      respostaReservaCreditoSchema.safeParse({ ...reserva, terminal_id: reserva.reserva_id }).success,
    ).toBe(false);
    expect(RESERVA_CREDITO_TTL_MINUTOS).toBe(RESERVA_VALE_TTL_MINUTOS);
  });

  it('busca da venda para a troca (F3-B45, D223): um modo só, o número com a loja e o caixa, o CPF válido', () => {
    expect(buscaVendasQuerySchema.parse({ codigo_ct: ' ct02010000000001267 ' }).codigo_ct).toMatchObject({
      lojaCodigo: 2,
      numeroCaixa: 1,
      numeroVenda: 126,
    });
    expect(buscaVendasQuerySchema.safeParse({ codigo_ct: 'CT02010000000001268' }).success).toBe(false);
    expect(buscaVendasQuerySchema.parse({ loja: '2', caixa: '0', numero: '126' })).toMatchObject({
      loja: 2,
      caixa: 0,
      numero: 126,
    });
    // O número só é único por loja e caixa: sem os dois, 400.
    expect(buscaVendasQuerySchema.safeParse({ numero: '126' }).success).toBe(false);
    expect(buscaVendasQuerySchema.safeParse({ loja: '2', numero: '126' }).success).toBe(false);
    expect(buscaVendasQuerySchema.safeParse({}).success).toBe(false);
    expect(
      buscaVendasQuerySchema.safeParse({ codigo_ct: 'CT02010000000001267', cpf: '52998224725' }).success,
    ).toBe(false);
    expect(buscaVendasQuerySchema.parse({ cpf: '529.982.247-25' }).cpf).toBe('52998224725');
    expect(buscaVendasQuerySchema.safeParse({ cpf: '52998224724' }).success).toBe(false);
    expect(buscaVendasQuerySchema.parse({ cpf: '11.222.333/0001-81' }).cpf).toBe('11222333000181');
    expect(mascararDocumento('52998224725')).toBe('***.982.247-**');
    expect(mascararDocumento('11222333000181')).toBe('**.222.333/0001-**');
    expect(mascararDocumento(null)).toBeNull();
    const busca = respostaBuscaVendasSchema.parse(ler('vendas.busca.resposta.json'));
    const item = busca.vendas[0]!.itens[0]!;
    expect(
      respostaBuscaVendasSchema.safeParse({
        ...busca,
        vendas: [{ ...busca.vendas[0]!, itens: [{ ...item, custo_unitario: '1.0000' }] }],
      }).success,
    ).toBe(false);
  });

  it('respostas são estritas: campo novo na API sem fixture/record C# quebra o contrato', () => {
    const estado = ler('estado.resposta.json') as Record<string, unknown>;
    expect(respostaEstadoSchema.safeParse({ ...estado, campo_novo: 1 }).success).toBe(false);
    const hb = ler('heartbeat.resposta.json') as Record<string, unknown>;
    expect(respostaHeartbeatSchema.safeParse({ ...hb, intervalos: { heartbeat_s: 30 } }).success).toBe(false);
  });
});
