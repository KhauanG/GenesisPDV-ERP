import { describe, expect, it } from 'vitest';
import {
  financeiroDoMovimentoCaixa,
  type ContextoMovimentoCaixa,
  type MovimentoCaixaDoFinanceiro,
} from './movimentos-caixa.js';

// Os vetores do gerador puro dos movimentos da gaveta (F4-B16; plano da Fase 4 › F4-B16). Ids inventados.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MOV = id(1);
const LOJA = id(2);
const CAIXA_LOJA = id(10);
const COFRE = id(11);

const mov = (tipo: string, valor: string, extra: Partial<MovimentoCaixaDoFinanceiro> = {}) => ({
  id: MOV,
  tipo,
  valor,
  cancelado: false,
  numeroCaixa: 3,
  ...extra,
});
const ctx = (extra: Partial<ContextoMovimentoCaixa> = {}): ContextoMovimentoCaixa => ({
  lojaId: LOJA,
  diaOperacional: '2027-01-31',
  caixaLoja: { id: CAIXA_LOJA, ativa: true },
  contaDestino: { id: COFRE, ativa: true },
  contaDestinoExcluida: false,
  deixadoPeloTurnoAnterior: '0.00',
  ...extra,
});
const gerar = (m: MovimentoCaixaDoFinanceiro, extra: Partial<ContextoMovimentoCaixa> = {}) =>
  financeiroDoMovimentoCaixa(m, ctx(extra));

describe('financeiroDoMovimentoCaixa', () => {
  it('a sangria e a sangria de fechamento saem da "Caixa – loja" para o destino', () => {
    for (const tipo of ['sangria', 'sangria_fechamento']) {
      const r = gerar(mov(tipo, '150.00'));
      expect(r).toEqual({
        situacao: 'transferir',
        transferencia: expect.objectContaining({
          origemContaId: CAIXA_LOJA,
          destinoContaId: COFRE,
          valor: '150.00',
          data: '2027-01-31',
          lojaId: LOJA,
          origem: 'sangria',
          origemId: MOV,
          ladoCaixaLoja: 'saida',
        }),
      });
    }
    const r = gerar(mov('sangria', '150.00'));
    if (r.situacao !== 'transferir') throw new Error('esperava transferir');
    expect(r.transferencia.descricao).toBe('Sangria do caixa 03 – 31/01: R$ 150,00');
  });

  it('o reforço vem do destino para a "Caixa – loja"', () => {
    expect(gerar(mov('reforco', '50.00'))).toMatchObject({
      situacao: 'transferir',
      transferencia: {
        origemContaId: COFRE,
        destinoContaId: CAIXA_LOJA,
        origem: 'reforco',
        ladoCaixaLoja: 'entrada',
      },
    });
  });

  it('a abertura lança só o que passa do que o turno anterior deixou na gaveta', () => {
    expect(gerar(mov('abertura', '200.00'))).toMatchObject({
      situacao: 'transferir',
      transferencia: {
        origem: 'abertura',
        valor: '200.00',
        origemContaId: COFRE,
        destinoContaId: CAIXA_LOJA,
      },
    });
    expect(gerar(mov('abertura', '200.00'), { deixadoPeloTurnoAnterior: '150.00' })).toMatchObject({
      situacao: 'transferir',
      transferencia: { valor: '50.00' },
    });
    expect(gerar(mov('abertura', '200.00'), { deixadoPeloTurnoAnterior: '200.00' })).toEqual({
      situacao: 'nada',
      motivo: 'coberto_pelo_turno_anterior',
    });
    expect(gerar(mov('abertura', '100.00'), { deixadoPeloTurnoAnterior: '180.00' })).toEqual({
      situacao: 'nada',
      motivo: 'coberto_pelo_turno_anterior',
    });
  });

  it('sem a conta de destino configurada, nada lança (o dinheiro fica na "Caixa – loja")', () => {
    expect(gerar(mov('sangria', '10.00'), { contaDestino: null })).toEqual({
      situacao: 'nada',
      motivo: 'sem_destino',
    });
  });

  it('o movimento cancelado estorna, com ou sem o destino de hoje', () => {
    expect(gerar(mov('sangria', '10.00', { cancelado: true }), { contaDestino: null })).toEqual({
      situacao: 'estornar',
      origem: 'sangria',
    });
    expect(gerar(mov('reforco', '10.00', { cancelado: true }))).toEqual({
      situacao: 'estornar',
      origem: 'reforco',
    });
  });

  it('os tipos do F4-B17 não lançam aqui', () => {
    for (const tipo of ['devolucao_troca', 'estorno_venda'])
      expect(gerar(mov(tipo, '10.00'))).toEqual({ situacao: 'nada', motivo: 'tipo_sem_financeiro' });
  });

  it('as pendências: o destino excluído ou inativo, a "Caixa – loja" ausente ou inativa, o destino igual a ela', () => {
    const motivos = (extra: Partial<ContextoMovimentoCaixa>) => {
      const r = gerar(mov('sangria', '10.00'), extra);
      if (r.situacao !== 'pendente') throw new Error('esperava pendência');
      return r.pendencias.map((p) => p.motivo);
    };
    expect(motivos({ contaDestino: null, contaDestinoExcluida: true })).toEqual(['conta_destino_ausente']);
    expect(motivos({ contaDestino: { id: COFRE, ativa: false }, caixaLoja: null })).toEqual([
      'conta_destino_inativa',
      'conta_corrente_ausente',
    ]);
    expect(motivos({ caixaLoja: { id: CAIXA_LOJA, ativa: false } })).toEqual(['conta_corrente_inativa']);
    expect(motivos({ contaDestino: { id: CAIXA_LOJA.toUpperCase(), ativa: true } })).toEqual([
      'conta_destino_igual',
    ]);
  });
});
