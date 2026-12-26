/**
 * Limites das rotas online do caixa (Fase 3, F3-B45; SYNC 20.3; README da API › decisão 271), na memória da instância,
 * como os outros limites do processo (`garantirLimitePorMinuto`, o throttler): cada instância conta os seus. Ficam:
 *
 * - **as rotas online por terminal**: 120 por minuto (`SYNC_ONLINE_POR_MINUTO`), somando a consulta e as reservas de
 *   vale e as consultas de venda (o F4 "Outras lojas" tem o limite próprio, F2-B35);
 * - **a busca por cliente** (CPF/CNPJ), mais apertada: 10 por minuto por terminal (`SYNC_CONSULTA_CLIENTE_POR_MINUTO`);
 * - **os erros da conferência de 4 dígitos** (D96, D214): 5 por vale e 10 por terminal em 15 min (`ContadorErros`).
 *   Só os dígitos errados contam (a conferência ausente não ajuda a adivinhar e não conta); o acerto não zera a conta
 *   (quem errou 4 vezes e acertou não ganha mais 5 tentativas). Passado o limite, `429 LIMITE_TAXA` com o
 *   `Retry-After` até o erro mais antigo sair da janela, antes de calcular o resumo.
 */
import {
  VALE_CONFERENCIA_ERROS_POR_TERMINAL,
  VALE_CONFERENCIA_ERROS_POR_VALE,
  VALE_CONFERENCIA_JANELA_MINUTOS,
} from '@genesis/shared';
import { ErroApi } from '../../comum/erros.js';
import { garantirLimitePorMinuto, limiteDoAmbiente } from '../../comum/limites-processo.js';
import { ErroSync } from '../erros.js';
import type { TerminalAutenticado } from '../terminal.js';

/** As rotas online por terminal (SYNC 20.3). */
export const ONLINE_POR_MINUTO_PADRAO = 120;
/** A busca de vendas por CPF/CNPJ por terminal (limites de privacidade do F3-B45). */
export const CONSULTA_CLIENTE_POR_MINUTO_PADRAO = 10;

/** `garantirLimitePorMinuto` com o envelope do sync: `429 LIMITE_TAXA` com `Retry-After: 60`. */
function limitar(chave: string, limite: number, mensagem: string): void {
  try {
    garantirLimitePorMinuto(chave, limite);
  } catch (e) {
    if (e instanceof ErroApi && e.codigo === 'LIMITE_TAXA') {
      throw new ErroSync('LIMITE_TAXA', mensagem, {}, { 'Retry-After': '60' });
    }
    throw e;
  }
}

/**
 * O terminal em desativação não usa as rotas online (SYNC 3.8, como a consulta de saldos), e cada chamada conta no
 * limite por minuto do terminal. Lido a cada chamada, para o teste ajustar.
 */
export function admitirOnline(terminal: TerminalAutenticado): void {
  if (terminal.status === 'desativando') {
    throw ErroSync.escopo('Terminal em desativação não usa as consultas online.');
  }
  limitar(
    `sync-online:${terminal.terminalId}`,
    limiteDoAmbiente('SYNC_ONLINE_POR_MINUTO', ONLINE_POR_MINUTO_PADRAO),
    'Muitas chamadas online seguidas deste caixa. Aguarde um minuto.',
  );
}

/** A busca por cliente (CPF/CNPJ): o limite próprio, além do das rotas online. */
export function admitirConsultaCliente(terminal: TerminalAutenticado): void {
  limitar(
    `sync-consulta-cliente:${terminal.terminalId}`,
    limiteDoAmbiente('SYNC_CONSULTA_CLIENTE_POR_MINUTO', CONSULTA_CLIENTE_POR_MINUTO_PADRAO),
    'Muitas buscas por cliente seguidas deste caixa. Aguarde um minuto.',
  );
}

/** Erros numa janela deslizante, por chave (o vale, o terminal). */
export class ContadorErros {
  private readonly erros = new Map<string, number[]>();

  constructor(private readonly janelaMs: number) {}

  private vivos(chave: string, agora: number): number[] {
    const lista = (this.erros.get(chave) ?? []).filter((t) => agora - t < this.janelaMs);
    if (lista.length) this.erros.set(chave, lista);
    else this.erros.delete(chave);
    return lista;
  }

  /** Quantos erros a chave tem na janela. */
  quantos(chave: string, agora = Date.now()): number {
    return this.vivos(chave, agora).length;
  }

  /** Segundos até a chave sair do limite (o erro mais antigo deixar a janela); nulo = abaixo do limite. */
  bloqueio(chave: string, limite: number, agora = Date.now()): number | null {
    const lista = this.vivos(chave, agora);
    if (lista.length < limite) return null;
    const libera = lista[lista.length - limite]! + this.janelaMs;
    return Math.max(1, Math.ceil((libera - agora) / 1000));
  }

  registrar(chave: string, agora = Date.now()): number {
    const lista = this.vivos(chave, agora);
    lista.push(agora);
    this.erros.set(chave, lista);
    if (this.erros.size > 10_000) {
      for (const k of [...this.erros.keys()]) this.vivos(k, agora);
    }
    return lista.length;
  }

  /** Só os testes: esquece tudo. */
  limpar(): void {
    this.erros.clear();
  }
}

/** Os erros da conferência de 4 dígitos (D214), um contador por instância. */
export const errosConferenciaVale = new ContadorErros(VALE_CONFERENCIA_JANELA_MINUTOS * 60_000);

export const chaveErrosVale = (valeId: string) => `vale:${valeId}`;
export const chaveErrosTerminal = (terminalId: string) => `terminal:${terminalId}`;

/**
 * O bloqueio em vigor da conferência (D214): o maior `Retry-After` entre o do vale (5 erros) e o do terminal (10), ou
 * nulo. Conferido antes do resumo: o vale e o terminal bloqueados não testam mais nenhum código.
 */
export function bloqueioConferencia(
  valeId: string,
  terminalId: string,
  agora = Date.now(),
): { segundos: number; escopo: 'vale' | 'terminal' } | null {
  const doVale = errosConferenciaVale.bloqueio(
    chaveErrosVale(valeId),
    VALE_CONFERENCIA_ERROS_POR_VALE,
    agora,
  );
  const doTerminal = errosConferenciaVale.bloqueio(
    chaveErrosTerminal(terminalId),
    VALE_CONFERENCIA_ERROS_POR_TERMINAL,
    agora,
  );
  if (doVale === null && doTerminal === null) return null;
  return (doVale ?? 0) >= (doTerminal ?? 0)
    ? { segundos: doVale!, escopo: 'vale' }
    : { segundos: doTerminal!, escopo: 'terminal' };
}
