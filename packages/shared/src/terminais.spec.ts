import { describe, expect, it } from 'vitest';
import {
  comPendencias,
  confirmarHardwareSchema,
  DISCO_LIVRE_AVISO_MB,
  DISCO_LIVRE_CRITICO_MB,
  duracaoLegivel,
  filtroTerminaisSchema,
  JANELA_LEITURAS_PENDENCIAS_MS,
  JANELA_RITMO_PENDENCIAS_MS,
  juntarLeituraPendencias,
  LIMIARES_CONEXAO,
  nivelDesvioRelogio,
  nivelDiscoLivre,
  nivelFilaImpressao,
  ressincronizarTerminalSchema,
  revogarTerminalSchema,
  ritmoPendencias,
  statusConexao,
  type LeituraPendencias,
} from './terminais.js';

const AGORA = Date.parse('2026-10-30T12:00:00.000Z');
const ha = (ms: number) => new Date(AGORA - ms).toISOString();

describe('statusConexao (ERP 12.1)', () => {
  it('online abaixo de 2 min, offline até 24 h, sem contato a partir de 24 h', () => {
    expect(statusConexao(ha(0), AGORA)).toBe('online');
    expect(statusConexao(ha(LIMIARES_CONEXAO.onlineMs - 1), AGORA)).toBe('online');
    expect(statusConexao(ha(LIMIARES_CONEXAO.onlineMs), AGORA)).toBe('offline');
    expect(statusConexao(ha(LIMIARES_CONEXAO.semContatoMs - 1), AGORA)).toBe('offline');
    expect(statusConexao(ha(LIMIARES_CONEXAO.semContatoMs), AGORA)).toBe('sem_contato');
  });

  it('nunca contatou (ou data inválida) = sem contato; aceita Date', () => {
    expect(statusConexao(null, AGORA)).toBe('sem_contato');
    expect(statusConexao(undefined, AGORA)).toBe('sem_contato');
    expect(statusConexao('não é data', AGORA)).toBe('sem_contato');
    expect(statusConexao(new Date(AGORA - 30_000), new Date(AGORA))).toBe('online');
  });
});

describe('comPendencias (ERP 12.1)', () => {
  it('só com eventos pendentes e mais de 1 h sem contato', () => {
    const umaHora = LIMIARES_CONEXAO.pendenciasMs;
    expect(comPendencias({ ultimoContatoEm: ha(umaHora + 1), eventosPendentes: 3 }, AGORA)).toBe(true);
    expect(comPendencias({ ultimoContatoEm: ha(umaHora), eventosPendentes: 3 }, AGORA)).toBe(false);
    expect(comPendencias({ ultimoContatoEm: ha(5 * 60_000), eventosPendentes: 3 }, AGORA)).toBe(false);
    expect(comPendencias({ ultimoContatoEm: ha(2 * umaHora), eventosPendentes: 0 }, AGORA)).toBe(false);
    expect(comPendencias({ ultimoContatoEm: null, eventosPendentes: 1 }, AGORA)).toBe(true);
  });
});

describe('entradas das ações de terminal', () => {
  it('revogar imediato e perdido exigem o nº do caixa; aceitar pendências não', () => {
    expect(revogarTerminalSchema.safeParse({ modo: 'aceitar_pendencias' }).success).toBe(true);
    const sem = revogarTerminalSchema.safeParse({ modo: 'imediato' });
    expect(sem.success).toBe(false);
    expect(sem.error?.issues[0]?.path).toEqual(['confirmacaoCaixa']);
    expect(revogarTerminalSchema.parse({ modo: 'perdido', confirmacaoCaixa: '2' })).toMatchObject({
      modo: 'perdido',
      confirmacaoCaixa: 2,
    });
    expect(revogarTerminalSchema.safeParse({ modo: 'outro', confirmacaoCaixa: 1 }).success).toBe(false);
  });

  it('ressincronizar: fluxo opcional e só dos fluxos do sync', () => {
    expect(ressincronizarTerminalSchema.parse({})).toEqual({});
    expect(ressincronizarTerminalSchema.parse({ fluxo: '' })).toEqual({});
    expect(ressincronizarTerminalSchema.parse({ fluxo: 'catalogo' })).toEqual({ fluxo: 'catalogo' });
    expect(ressincronizarTerminalSchema.safeParse({ fluxo: 'vendas' }).success).toBe(false);
  });

  it('filtro da listagem: padrões e valores vazios da URL', () => {
    expect(filtroTerminaisSchema.parse({})).toEqual({ situacao: 'ativos', conexao: 'todos' });
    expect(filtroTerminaisSchema.parse({ lojaId: '', situacao: '', versaoApp: '' })).toEqual({
      situacao: 'ativos',
      conexao: 'todos',
    });
    expect(filtroTerminaisSchema.safeParse({ conexao: 'qualquer' }).success).toBe(false);
  });
});

describe('confirmarHardwareSchema (ERP 12.4; SYNC 20.5)', () => {
  it('exige o id pendente que a tela mostrou, no formato do cabeçalho X-Genesis-Id-Hardware', () => {
    expect(confirmarHardwareSchema.safeParse({ idHardwarePendente: 'A'.repeat(64) }).success).toBe(true);
    expect(confirmarHardwareSchema.safeParse({}).success).toBe(false);
    expect(confirmarHardwareSchema.safeParse({ idHardwarePendente: 'curto' }).success).toBe(false);
    expect(confirmarHardwareSchema.safeParse({ idHardwarePendente: 'A'.repeat(63) + '!' }).success).toBe(
      false,
    );
  });
});

describe('saúde do computador do terminal (PDV 32.2; SYNC 21.2; Central do PDV G15)', () => {
  it('nivelDiscoLivre: abaixo de 1 GB aviso, abaixo de 200 MB crítico (os limites do Painel do PDV); sem valor, null', () => {
    expect(DISCO_LIVRE_AVISO_MB).toBe(1024);
    expect(DISCO_LIVRE_CRITICO_MB).toBe(200);
    expect(nivelDiscoLivre(null)).toBeNull();
    expect(nivelDiscoLivre(undefined)).toBeNull();
    expect(nivelDiscoLivre(48_210)).toBe('normal');
    // O heartbeat manda MB arredondado para baixo: 1023 MB é "menos de 1 GB" em bytes também.
    expect(nivelDiscoLivre(1024)).toBe('normal');
    expect(nivelDiscoLivre(1023)).toBe('aviso');
    expect(nivelDiscoLivre(200)).toBe('aviso');
    expect(nivelDiscoLivre(199)).toBe('critico');
    expect(nivelDiscoLivre(0)).toBe('critico');
  });

  it('nivelFilaImpressao: qualquer comprovante esperando é aviso; nunca crítico', () => {
    expect(nivelFilaImpressao(0)).toBe('normal');
    expect(nivelFilaImpressao(null)).toBe('normal');
    expect(nivelFilaImpressao(1)).toBe('aviso');
    expect(nivelFilaImpressao(250)).toBe('aviso');
  });
});

describe('relógio do terminal (SYNC 12.3, 12.4, 21.2; C16)', () => {
  const MIN = 60_000;
  it('nivelDesvioRelogio: > 2 min aviso, > 5 min crítico, nos dois sentidos; sem amostra, null', () => {
    expect(nivelDesvioRelogio(null)).toBeNull();
    expect(nivelDesvioRelogio(undefined)).toBeNull();
    expect(nivelDesvioRelogio(2 * MIN)).toBe('normal');
    expect(nivelDesvioRelogio(-2 * MIN - 1)).toBe('aviso');
    expect(nivelDesvioRelogio(5 * MIN)).toBe('aviso');
    expect(nivelDesvioRelogio(5 * MIN + 1)).toBe('critico');
    expect(nivelDesvioRelogio(-3 * 3_600_000)).toBe('critico');
  });

  it('duracaoLegivel: segundos, minutos, horas e, a partir de 48 h, dias (a mesma na API e no ERP)', () => {
    expect(duracaoLegivel(45_000)).toBe('45 s');
    expect(duracaoLegivel(-7 * MIN)).toBe('7 min');
    expect(duracaoLegivel(3 * 60 * MIN + 12 * MIN)).toBe('3 h 12 min');
    expect(duracaoLegivel(5 * 60 * MIN)).toBe('5 h');
    expect(duracaoLegivel(47 * 60 * MIN)).toBe('47 h');
    expect(duracaoLegivel(-72 * 60 * MIN)).toBe('3 dias');
    expect(duracaoLegivel(12 * 86_400_000)).toBe('12 dias');
  });
});

describe('ritmoPendencias (ERP 12.4; F3-B66, D266)', () => {
  const T0 = Date.parse('2026-12-30T12:00:00.000Z');
  const l = (min: number, pendentes: number): LeituraPendencias => ({
    heartbeatEm: T0 + min * 60_000,
    pendentes,
  });
  /** O ritmo com a tela relendo logo depois do último heartbeat (30 s), como num caixa online. */
  const ritmo = (leituras: LeituraPendencias[]) =>
    ritmoPendencias(leituras, leituras.at(-1)!.heartbeatEm + 30_000);

  it('zerado: a última leitura sem pendência, com ou sem leitura antes (e mesmo com o heartbeat velho)', () => {
    expect(ritmo([l(0, 0)])).toEqual({ tipo: 'zerado' });
    expect(ritmo([l(0, 500), l(1, 0)])).toEqual({ tipo: 'zerado' });
    expect(ritmoPendencias([l(0, 0)], T0 + 3 * 3_600_000)).toEqual({ tipo: 'zerado' });
  });

  it('primeira leitura: nenhuma ou só uma (ainda não dá para comparar)', () => {
    expect(ritmoPendencias([], T0)).toEqual({ tipo: 'primeira_leitura' });
    expect(ritmo([l(0, 480)])).toEqual({ tipo: 'primeira_leitura' });
  });

  it('caindo: quantos por minuto na janela de 5 min e quantos minutos faltam (arredonda para cima)', () => {
    expect(ritmo([l(0, 600), l(1, 480)])).toEqual({ tipo: 'caindo', porMinuto: 120, faltamMin: 4 });
    // A mais antiga da janela vale: um heartbeat sem baixa no meio não zera a conta.
    expect(ritmo([l(0, 600), l(1, 480), l(2, 480)])).toEqual({
      tipo: 'caindo',
      porMinuto: 60,
      faltamMin: 8,
    });
    // Leituras de mais de 5 min atrás saem da conta (o ritmo é o de agora).
    expect(ritmo([l(0, 8000), l(6, 1000), l(7, 900)])).toEqual({
      tipo: 'caindo',
      porMinuto: 100,
      faltamMin: 9,
    });
    expect(JANELA_RITMO_PENDENCIAS_MS).toBe(5 * 60_000);
  });

  it('caindo pela leitura anterior quando o heartbeat demorou mais que a janela', () => {
    expect(ritmo([l(0, 900), l(10, 300)])).toEqual({ tipo: 'caindo', porMinuto: 60, faltamMin: 5 });
  });

  it('parado: desde o heartbeat em que baixou pela última vez, ou desde a primeira leitura', () => {
    expect(ritmo([l(0, 300), l(1, 300)])).toEqual({ tipo: 'parado', desdeEm: T0 });
    expect(ritmo([l(0, 400), l(1, 300), l(7, 300), l(8, 300)])).toEqual({
      tipo: 'parado',
      desdeEm: T0 + 60_000,
    });
    // Subindo (o caixa vende mais rápido do que manda) também é "sem baixar".
    expect(ritmo([l(0, 300), l(1, 320)])).toEqual({ tipo: 'parado', desdeEm: T0 });
  });

  it('sem heartbeat: com o último heartbeat além do limite de online, nem o ritmo de antes nem a primeira leitura', () => {
    const caindo = [l(0, 600), l(1, 480)];
    // Ainda dentro dos 2 min: o ritmo vale.
    expect(ritmoPendencias(caindo, T0 + 60_000 + LIMIARES_CONEXAO.onlineMs - 1)).toMatchObject({
      tipo: 'caindo',
    });
    // A internet do caixa caiu: 10 min depois do último heartbeat, nada de "faltam ~4 min".
    expect(ritmoPendencias(caindo, T0 + 11 * 60_000)).toEqual({
      tipo: 'sem_heartbeat',
      desdeEm: T0 + 60_000,
    });
    // O caixa offline há 2 dias, com uma leitura só: não promete a "próxima leitura".
    expect(ritmoPendencias([l(0, 3000)], T0 + 2 * 86_400_000)).toEqual({
      tipo: 'sem_heartbeat',
      desdeEm: T0,
    });
    expect(ritmoPendencias([l(0, 300), l(1, 300)], T0 + 30 * 60_000)).toEqual({
      tipo: 'sem_heartbeat',
      desdeEm: T0 + 60_000,
    });
  });

  it('juntarLeituraPendencias: uma por heartbeat, em ordem, só os últimos 30 min (mais a âncora), nada sem heartbeat', () => {
    const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
    let leituras = juntarLeituraPendencias([], iso(0), 600);
    leituras = juntarLeituraPendencias(leituras, iso(0), 600);
    expect(leituras).toEqual([l(0, 600)]);
    leituras = juntarLeituraPendencias(leituras, iso(1), 480);
    expect(leituras).toEqual([l(0, 600), l(1, 480)]);
    expect(juntarLeituraPendencias(leituras, null, 10)).toEqual(leituras);
    expect(juntarLeituraPendencias(leituras, iso(0.5), 10)).toEqual(leituras);
    // A de 0 min sai do corte; a de 1 min (onde baixou pela última vez) ficaria de qualquer jeito.
    expect(juntarLeituraPendencias(leituras, iso(31), 100)).toEqual([l(1, 480), l(31, 100)]);
    expect(JANELA_LEITURAS_PENDENCIAS_MS).toBe(30 * 60_000);
  });

  it('parado há 2 h com a tela aberta (heartbeat a cada 30 s): o "sem baixar há" conta as 2 h, não os 30 min do corte', () => {
    const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
    let leituras: LeituraPendencias[] = [];
    for (let min = 0; min <= 120; min += 0.5) leituras = juntarLeituraPendencias(leituras, iso(min), 300);
    expect(ritmo(leituras)).toEqual({ tipo: 'parado', desdeEm: T0 });
    // A primeira leitura (a âncora) e as dos últimos 30 min: a memória da tela continua limitada.
    expect(leituras[0]).toEqual(l(0, 300));
    expect(leituras.length).toBe(1 + 61);

    // Baixou aos 10 min e parou: conta desde os 10 min, mesmo 2 h depois (a leitura de antes da queda já saiu).
    leituras = [];
    for (let min = 0; min <= 130; min += 0.5)
      leituras = juntarLeituraPendencias(leituras, iso(min), min < 10 ? 400 : 300);
    expect(ritmo(leituras)).toEqual({ tipo: 'parado', desdeEm: T0 + 10 * 60_000 });
    expect(leituras[0]).toEqual(l(10, 300));
  });
});
