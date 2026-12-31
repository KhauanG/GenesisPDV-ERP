/**
 * A gravação em lotes da importação das contas (F4-B11; README da API › decisão 318), com dublês da gravação de cada
 * linha e do banco: o savepoint por linha (a que falha vira erro e as outras do lote seguem), a conta que já existia
 * (`criada: false`) em "Sem alteração" e fora dos criados e dos totais, o lote que falha inteiro sem parar os
 * seguintes, o crédito refeito uma vez por lote e a localização da auditoria. A falha de verdade no Postgres (o
 * savepoint desfazendo só a linha) está em `test/integracao/importacao-contas.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContaPlanilha, LinhaContaImportada } from './contas.js';
import { Importacoes } from './importacao.js';

const dubles = vi.hoisted(() => ({
  gravarContaImportada: vi.fn(),
  recalcularCreditoPessoas: vi.fn(),
}));
vi.mock('./contas.js', async (original) => ({
  ...(await original<typeof import('./contas.js')>()),
  gravarContaImportada: dubles.gravarContaImportada,
}));
vi.mock('../financeiro/credito-pessoas.js', async (original) => ({
  ...(await original<typeof import('../financeiro/credito-pessoas.js')>()),
  recalcularCreditoPessoas: dubles.recalcularCreditoPessoas,
}));

// Pessoas e loja inventadas.
const MARIA = '0190a000-0000-7000-8000-0000000000c1';
const JOAO = '0190a000-0000-7000-8000-0000000000c2';
const FORNECEDOR = '0190a000-0000-7000-8000-0000000000c3';
const LOJA = '0190a000-0000-7000-8000-0000000000d1';

const linha = (n: number, pessoaId: string, valor: string, tipo: 'receber' | 'pagar' = 'receber') => {
  const conta: ContaPlanilha = {
    tipo,
    pessoaId,
    lojaId: LOJA,
    planoContasId: '0190a000-0000-7000-8000-0000000000e1',
    formaPagamentoId: null,
    descricao: 'Importação do sistema anterior',
    documento: `CAD-${n}`,
    dataLancamento: '2026-12-01',
    competencia: '2026-12-01',
    vencimento: '2027-01-10',
    valor,
    valorPago: '0.00',
    dataPagamento: null,
    origemItem: `linha:${n}`,
  };
  const l: LinhaContaImportada = {
    linha: n,
    acao: 'criar',
    descricao: `linha ${n}`,
    registroId: null,
    erros: [],
    avisos: [],
    conta,
    tipoConta: tipo,
  };
  return l;
};

describe('gravarContas (F4-B11): os lotes, o savepoint por linha e os totais', () => {
  let consultas: string[];
  let transacoes: number;
  let loteQueCai: number | null;
  let relatorio: LinhaContaImportada[];

  const importacoes = () => {
    const cx = {
      transacao: vi.fn(async (fn: (tx: unknown, cliente: unknown) => Promise<unknown>, opcoes: unknown) => {
        transacoes++;
        expect(opcoes).toEqual({ travaVersao: true, esperaSemLimite: true });
        consultas.push(`begin ${transacoes}`);
        if (transacoes === loteQueCai) throw new Error('A conexão com o banco caiu.');
        const cliente = { query: async (q: string) => void consultas.push(q) };
        const r = await fn({ tx: transacoes }, cliente);
        consultas.push(`commit ${transacoes}`);
        return r;
      }),
    };
    const d = {
      tenancy: { cx: () => cx },
      tarefas: { registrarTipo: vi.fn() },
      armazenamento: {},
      auditoria: {},
      custoCombos: {},
      permissoes: {},
    };
    const imp = new Importacoes(d as never);
    vi.spyOn(imp as never as { relatorio: () => Promise<string> }, 'relatorio').mockImplementation(
      async (...args: unknown[]) => {
        relatorio = (args[2] as LinhaContaImportada[]).filter((l) => l.erros.length);
        return 'arquivo-relatorio';
      },
    );
    return imp as unknown as {
      gravarContas(
        sessao: unknown,
        origem: unknown,
        e: { progresso: () => Promise<void> },
        linhas: LinhaContaImportada[],
        origemId: string,
        nomeArquivo: string,
      ): Promise<{ resultado: Record<string, unknown>; arquivoId: string | null }>;
    };
  };

  beforeEach(() => {
    process.env.IMPORTACAO_CONTAS_POR_LOTE = '2';
    consultas = [];
    transacoes = 0;
    loteQueCai = null;
    relatorio = [];
    dubles.gravarContaImportada.mockReset();
    dubles.recalcularCreditoPessoas.mockReset();
    dubles.recalcularCreditoPessoas.mockImplementation(async () => void consultas.push('recalcular'));
  });

  it('a linha que falha volta ao savepoint e vira erro; a outra do lote e a já existente seguem', async () => {
    const linhas = [
      linha(2, MARIA, '10.00'),
      linha(3, JOAO, '20.00'),
      linha(4, FORNECEDOR, '30.00', 'pagar'),
    ];
    linhas.push(linha(5, JOAO, '40.00'));
    dubles.gravarContaImportada.mockImplementation(
      async (_tx, deps: { creditoAdiado: Set<string> }, _aud, _origem, conta: ContaPlanilha, ...resto) => {
        expect(resto).toEqual([
          '0190a000-0000-7000-8000-00000000aaaa',
          'contas.csv',
          'Financeiro › Importação de contas',
        ]);
        if (conta.origemItem === 'linha:3') throw new Error('Pessoa não encontrada.');
        if (conta.tipo === 'receber') deps.creditoAdiado.add(conta.pessoaId);
        if (conta.origemItem === 'linha:4') return { id: 'conta-4', codigo: 4, criada: false };
        return { id: `conta-${conta.origemItem}`, codigo: 1, criada: true };
      },
    );
    const r = await importacoes().gravarContas(
      { usuarioId: 'u' },
      { origem: 'importacao' },
      { progresso: async () => {} },
      linhas,
      '0190a000-0000-7000-8000-00000000aaaa',
      'contas.csv',
    );
    // Dois lotes, cada linha no seu savepoint, o crédito refeito uma vez no fim de cada lote.
    expect(consultas).toEqual([
      'begin 1',
      'savepoint conta_importada',
      'release savepoint conta_importada',
      'savepoint conta_importada',
      'rollback to savepoint conta_importada',
      'recalcular',
      'commit 1',
      'begin 2',
      'savepoint conta_importada',
      'release savepoint conta_importada',
      'savepoint conta_importada',
      'release savepoint conta_importada',
      'recalcular',
      'commit 2',
    ]);
    expect(dubles.recalcularCreditoPessoas.mock.calls.map((c) => c[1])).toEqual([[MARIA], [JOAO]]);
    expect(linhas.map((l) => l.acao)).toEqual(['criar', 'ignorar', 'sem_alteracao', 'criar']);
    expect(linhas[1]!.erros).toEqual(['Pessoa não encontrada.']);
    expect(linhas[1]!.conta).toBeNull();
    expect(linhas[2]!.conta).toBeNull();
    expect(r.resultado).toMatchObject({
      tipo: 'contas',
      criados: 2,
      semAlteracao: 1,
      comErro: 1,
      totaisContas: {
        receber: { contas: 2, valor: '50.00', pago: '0.00', aberto: '50.00' },
        pagar: { contas: 0, valor: '0.00', pago: '0.00', aberto: '0.00' },
        pessoas: 2,
      },
    });
    expect(r.arquivoId).toBe('arquivo-relatorio');
    expect(relatorio.map((l) => l.linha)).toEqual([3]);
  });

  it('o lote que falha inteiro vira erro em todas as linhas dele e os seguintes continuam', async () => {
    const linhas = [
      linha(2, MARIA, '10.00'),
      linha(3, JOAO, '20.00'),
      linha(4, MARIA, '30.00'),
      linha(5, JOAO, '40.00'),
      linha(6, MARIA, '50.00'),
    ];
    loteQueCai = 2;
    dubles.gravarContaImportada.mockImplementation(
      async (_tx, deps: { creditoAdiado: Set<string> }, ...a) => {
        const conta = a[2] as ContaPlanilha;
        deps.creditoAdiado.add(conta.pessoaId);
        return { id: `conta-${conta.origemItem}`, codigo: 1, criada: true };
      },
    );
    const r = await importacoes().gravarContas(
      { usuarioId: 'u' },
      { origem: 'importacao' },
      { progresso: async () => {} },
      linhas,
      '0190a000-0000-7000-8000-00000000aaaa',
      'contas.csv',
    );
    expect(transacoes).toBe(3);
    expect(linhas.map((l) => l.acao)).toEqual(['criar', 'criar', 'ignorar', 'ignorar', 'criar']);
    expect(linhas[2]!.erros).toEqual(['A conexão com o banco caiu.']);
    expect(linhas[3]!.erros).toEqual(['A conexão com o banco caiu.']);
    expect(r.resultado).toMatchObject({
      criados: 3,
      comErro: 2,
      totaisContas: { receber: { contas: 3, valor: '80.00' }, pessoas: 2 },
    });
    expect(relatorio.map((l) => l.linha)).toEqual([4, 5]);
  });
});
