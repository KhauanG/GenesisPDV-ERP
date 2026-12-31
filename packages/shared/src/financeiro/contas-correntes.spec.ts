import { describe, expect, it } from 'vitest';
import {
  alterarContaCorrenteSchema,
  chaveCaixaLoja,
  criarContaCorrenteSchema,
  extratoContaCorrenteQuerySchema,
  lancamentoContaCorrenteSchema,
  transferenciaContaCorrenteSchema,
} from './contas-correntes.js';

const ID = '01890a5d-ac96-774b-bcce-b302099a8057';
const ID2 = '01890a5d-ac96-774b-bcce-b302099a8058';

describe('cadastro da conta corrente (F4-B5; ERP 14.7)', () => {
  it('o banco é obrigatório fora do caixa; o saldo inicial vazio é zero e aceita sinal e vírgula', () => {
    const semBanco = criarContaCorrenteSchema.safeParse({ descricao: 'Banco X', dataSaldo: '2026-12-01' });
    expect(semBanco.success).toBe(false);
    expect(semBanco.error!.issues.map((i) => i.path.join('.'))).toContain('bancoCodigo');
    const caixa = criarContaCorrenteSchema.parse({
      descricao: 'Cofre',
      tipo: 'caixa',
      dataSaldo: '2026-12-01',
    });
    expect(caixa).toMatchObject({ bancoCodigo: null, saldoInicial: '0.00', ativa: true, lojaId: null });
    const banco = criarContaCorrenteSchema.parse({
      descricao: 'Banco X – conta movimento',
      bancoCodigo: '341',
      saldoInicial: '-150,5',
      dataSaldo: '2026-12-01',
    });
    expect(banco).toMatchObject({ tipo: 'conta_corrente', saldoInicial: '-150.50' });
  });

  it('a alteração pede a versão e a confirmação da inativação é falsa por padrão', () => {
    const r = alterarContaCorrenteSchema.parse({
      versao: 2,
      descricao: 'Cofre',
      tipo: 'caixa',
      dataSaldo: '2026-12-01',
      ativa: false,
    });
    expect(r.confirmarInativacao).toBe(false);
    expect(
      alterarContaCorrenteSchema.safeParse({ descricao: 'Cofre', tipo: 'caixa', dataSaldo: '2026-12-01' })
        .success,
    ).toBe(false);
  });

  it('a chave da "Caixa – loja" leva o id da loja', () => {
    expect(chaveCaixaLoja(ID)).toBe(`caixa_loja:${ID}`);
  });
});

describe('extrato, lançamento e transferência (F4-B5; ERP 14.7)', () => {
  it('o período: início até o fim, no máximo um ano', () => {
    expect(
      extratoContaCorrenteQuerySchema.safeParse({ inicio: '2026-12-01', fim: '2026-12-31' }).success,
    ).toBe(true);
    expect(
      extratoContaCorrenteQuerySchema.safeParse({ inicio: '2026-12-31', fim: '2026-12-01' }).success,
    ).toBe(false);
    expect(
      extratoContaCorrenteQuerySchema.safeParse({ inicio: '2025-12-01', fim: '2026-12-01' }).success,
    ).toBe(true);
    expect(
      extratoContaCorrenteQuerySchema.safeParse({ inicio: '2025-11-30', fim: '2026-12-01' }).success,
    ).toBe(false);
  });

  it('o lançamento: valor positivo com 2 casas, plano obrigatório', () => {
    const ok = lancamentoContaCorrenteSchema.parse({
      natureza: 'saida',
      valor: '39,9',
      data: '2026-12-29',
      descricao: 'Tarifa do mês',
      planoContasId: ID,
    });
    expect(ok.valor).toBe('39.90');
    for (const valor of ['0', '-1', '1,999', 'abc'])
      expect(
        lancamentoContaCorrenteSchema.safeParse({
          natureza: 'saida',
          valor,
          data: '2026-12-29',
          descricao: 'x',
          planoContasId: ID,
        }).success,
      ).toBe(false);
    expect(
      lancamentoContaCorrenteSchema.safeParse({
        natureza: 'entrada',
        valor: '1',
        data: '2026-12-29',
        descricao: 'x',
      }).success,
    ).toBe(false);
  });

  it('a transferência recusa a mesma conta na origem e no destino', () => {
    const base = { valor: '100', data: '2026-12-30', descricao: 'Depósito do cofre' };
    expect(
      transferenciaContaCorrenteSchema.safeParse({ ...base, origemContaId: ID, destinoContaId: ID2 }).success,
    ).toBe(true);
    const mesma = transferenciaContaCorrenteSchema.safeParse({
      ...base,
      origemContaId: ID,
      destinoContaId: ID.toUpperCase(),
    });
    expect(mesma.success).toBe(false);
    expect(mesma.error!.issues[0]!.path).toEqual(['destinoContaId']);
  });
});
