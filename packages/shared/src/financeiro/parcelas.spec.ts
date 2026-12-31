import { describe, expect, it } from 'vitest';
import { dec } from '../decimal.js';
import { gerador } from '../gerador.teste.js';
import { parcelasMensaisVenda } from '../vendas.js';
import type { SituacaoParcelaFinanceira } from './contratos.js';
import { limitarJurosMulta, resumoBaixas, type BaixaResumo } from './juros.js';
import {
  dividirEmParcelas,
  dividirParcelas,
  ErroRegraFinanceira,
  parcelasCrediarioCaixa,
  saldoParcela,
  situacaoParcela,
  situacaoPelasBaixas,
  taxaAdquirente,
  type IntervaloParcelas,
  type ParcelaGerada,
} from './parcelas.js';
import { lerVetor } from './vetores.teste.js';

const VETORES = lerVetor<{
  divisao: { nome: string; total: string; n: number; esperado: string[] }[];
  taxa: {
    nome: string;
    valor: string;
    taxaPct: string;
    n: number;
    esperado: { taxa: string; partes: string[] };
  }[];
  parcelas: {
    nome: string;
    total: string;
    n: number;
    primeiroVencimento: string;
    intervalo: IntervaloParcelas;
    esperado: ParcelaGerada[];
  }[];
  erros: {
    nome: string;
    total: string;
    n: number;
    primeiroVencimento: string;
    intervalo: IntervaloParcelas;
    codigo: string;
  }[];
  caderneta: {
    nome: string;
    diaVenda: string;
    valor: string;
    n: number;
    primeiroVencimentoDias: number;
    esperado: ParcelaGerada[];
  }[];
  errosCaderneta: {
    nome: string;
    diaVenda: string;
    valor: string;
    n: number;
    primeiroVencimentoDias: number;
    codigo: string;
  }[];
}>('parcelas.vetores.json');

const soma = (partes: readonly string[]) => partes.reduce((s, p) => s.plus(dec(p)), dec(0)).toFixed(2);

describe('parcelas.vetores.json (o caixa confere os mesmos no F4-B26)', () => {
  it.each(VETORES.divisao)('divisão: $nome', (caso) => {
    expect(dividirEmParcelas(caso.total, caso.n)).toEqual(caso.esperado);
  });

  it.each(VETORES.taxa)('taxa da adquirente: $nome', (caso) => {
    const taxa = taxaAdquirente(caso.valor, caso.taxaPct);
    expect(taxa).toBe(caso.esperado.taxa);
    expect(dividirEmParcelas(taxa, caso.n)).toEqual(caso.esperado.partes);
  });

  it.each(VETORES.parcelas)('parcelas: $nome', (caso) => {
    expect(dividirParcelas(caso.total, caso.n, caso.primeiroVencimento, caso.intervalo)).toEqual(
      caso.esperado,
    );
  });

  it.each(VETORES.erros)('recusa: $nome', (caso) => {
    const chamar = () => dividirParcelas(caso.total, caso.n, caso.primeiroVencimento, caso.intervalo);
    expect(chamar).toThrow(ErroRegraFinanceira);
    try {
      chamar();
    } catch (e) {
      expect((e as ErroRegraFinanceira).codigo).toBe(caso.codigo);
    }
  });

  it.each(VETORES.caderneta)('caderneta: $nome', (caso) => {
    expect(parcelasCrediarioCaixa(caso.diaVenda, caso.valor, caso.n, caso.primeiroVencimentoDias)).toEqual(
      caso.esperado,
    );
  });

  it.each(VETORES.errosCaderneta)('caderneta recusa: $nome', (caso) => {
    const chamar = () =>
      parcelasCrediarioCaixa(caso.diaVenda, caso.valor, caso.n, caso.primeiroVencimentoDias);
    expect(chamar).toThrow(ErroRegraFinanceira);
    try {
      chamar();
    } catch (e) {
      expect((e as ErroRegraFinanceira).codigo).toBe(caso.codigo);
    }
  });
});

describe('propriedades da divisão', () => {
  it('a soma das partes é sempre o total (parcelas, taxa e gorjeta), e só a primeira passa das outras', () => {
    const g = gerador(20261231);
    for (let i = 0; i < 2000; i++) {
      const total = g.decimal(100_000, 2, true);
      const n = g.inteiro(1, 120);
      const partes = dividirEmParcelas(total, n);
      expect(partes).toHaveLength(n);
      expect(soma(partes)).toBe(dec(total).toFixed(2));
      const resto = partes.slice(1);
      expect(new Set(resto).size).toBeLessThanOrEqual(1);
      if (resto.length) {
        const diferenca = dec(partes[0]!).minus(dec(resto[0]!));
        expect(diferenca.gte(0) && diferenca.lt(dec(n).div(100))).toBe(true);
      }
    }
  });

  it('a taxa e a gorjeta repartidas pelas parcelas do cartão somam a taxa e a gorjeta do pagamento', () => {
    const g = gerador(7);
    for (let i = 0; i < 1000; i++) {
      const n = g.inteiro(1, 18);
      // Pelo menos R$ 1,00 por parcela: com menos, a sobra da taxa na primeira pode passar da parcela (R$ 0,36 em 18
      // vezes a 10%), e o gerador da venda (F4-B15) é quem recusa esse caso pelo CHECK.
      const valor = dec(g.decimal(50_000, 2)).plus(n).toFixed(2);
      const taxa = taxaAdquirente(valor, g.decimal(10, 4, true));
      const gorjeta = g.decimal(500, 2, true);
      const parcelas = dividirEmParcelas(valor, n);
      const taxas = dividirEmParcelas(taxa, n);
      const gorjetas = dividirEmParcelas(gorjeta, n);
      expect(soma(parcelas)).toBe(valor);
      expect(soma(taxas)).toBe(taxa);
      expect(soma(gorjetas)).toBe(dec(gorjeta).toFixed(2));
      // A taxa da parcela nunca passa do valor dela (o desconto ≤ valor do CHECK).
      parcelas.forEach((p, k) => expect(dec(taxas[k]!).lte(dec(p))).toBe(true));
    }
  });

  it('as parcelas geradas somam o total, sem parcela zero, e vencem em ordem', () => {
    const g = gerador(42);
    const intervalos: IntervaloParcelas[] = [
      { tipo: 'mensal' },
      { tipo: 'quinzenal' },
      { tipo: 'dias', dias: 7 },
    ];
    for (let i = 0; i < 500; i++) {
      const n = g.inteiro(1, 120);
      const total = dec(g.decimal(50_000, 2)).plus(dec(n).div(100)).toFixed(2);
      const dia = `20${g.inteiro(26, 40)}-${String(g.inteiro(1, 12)).padStart(2, '0')}-${String(g.inteiro(1, 28)).padStart(2, '0')}`;
      const parcelas = dividirParcelas(total, n, dia, g.escolher(intervalos));
      expect(soma(parcelas.map((p) => p.valor))).toBe(total);
      expect(parcelas.every((p) => dec(p.valor).gt(0))).toBe(true);
      expect(parcelas.map((p) => p.numero)).toEqual(Array.from({ length: n }, (_, k) => k + 1));
      for (let k = 1; k < n; k++) expect(parcelas[k]!.vencimento > parcelas[k - 1]!.vencimento).toBe(true);
    }
  });

  it('divide os valores igual ao parcelasMensaisVenda das vendas (uma regra só)', () => {
    const g = gerador(3);
    for (let i = 0; i < 300; i++) {
      const valor = g.decimal(10_000, 2);
      const n = g.inteiro(1, 24);
      expect(parcelasMensaisVenda('2026-01-31', valor, n).map((p) => p.valor)).toEqual(
        dividirEmParcelas(valor, n),
      );
    }
  });

  it('o mensal conta do primeiro vencimento, sem arrastar o dia curto (31/01 → 28/02 → 31/03)', () => {
    expect(dividirParcelas('3.00', 3, '2026-01-31', { tipo: 'mensal' }).map((p) => p.vencimento)).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ]);
  });
});

describe('saldo e situação da parcela', () => {
  const parcela = (
    situacao: SituacaoParcelaFinanceira,
    vencimento: string,
    liquido: string,
    pago: string,
  ) => ({
    situacao,
    vencimento,
    valorLiquido: liquido,
    valorPago: pago,
  });

  it('o saldo é o líquido menos o pago', () => {
    expect(saldoParcela({ valorLiquido: '96.01', valorPago: '46.67' })).toBe('49.34');
  });

  it('a Atrasada é derivada: saldo > 0 e vencimento antes de hoje, no lugar de Em aberto, Parcial e Boleto enviado', () => {
    const hoje = '2026-12-30';
    expect(situacaoParcela(parcela('em_aberto', '2026-12-29', '100.00', '0'), hoje)).toBe('atrasada');
    expect(situacaoParcela(parcela('parcial', '2026-12-01', '100.00', '40.00'), hoje)).toBe('atrasada');
    expect(situacaoParcela(parcela('boleto_enviado', '2026-12-01', '100.00', '0'), hoje)).toBe('atrasada');
    // No dia do vencimento ainda não está atrasada.
    expect(situacaoParcela(parcela('em_aberto', '2026-12-30', '100.00', '0'), hoje)).toBe('em_aberto');
    expect(situacaoParcela(parcela('parcial', '2027-01-10', '100.00', '40.00'), hoje)).toBe('parcial');
    // Quitada, cancelada e renegociada ficam como gravadas, mesmo vencidas.
    expect(situacaoParcela(parcela('quitada', '2026-01-01', '100.00', '100.00'), hoje)).toBe('quitada');
    expect(situacaoParcela(parcela('cancelada', '2026-01-01', '100.00', '0'), hoje)).toBe('cancelada');
    expect(situacaoParcela(parcela('renegociada', '2026-01-01', '100.00', '0'), hoje)).toBe('renegociada');
    // Saldo zero com a situação ainda não recalculada não aparece como atrasada.
    expect(situacaoParcela(parcela('parcial', '2026-01-01', '100.00', '100.00'), hoje)).toBe('parcial');
  });

  it('a situação gravada pelas baixas: quitada, parcial e a volta a Em aberto no estorno', () => {
    expect(situacaoPelasBaixas('em_aberto', '100.00', '100.00', 1)).toBe('quitada');
    expect(situacaoPelasBaixas('em_aberto', '100.00', '40.00', 1)).toBe('parcial');
    expect(situacaoPelasBaixas('quitada', '100.00', '40.00', 1)).toBe('parcial');
    expect(situacaoPelasBaixas('quitada', '100.00', '0.00', 0)).toBe('em_aberto');
    expect(situacaoPelasBaixas('parcial', '100.00', '0.00', 0)).toBe('em_aberto');
    expect(situacaoPelasBaixas('boleto_enviado', '100.00', '0.00', 0)).toBe('boleto_enviado');
    expect(situacaoPelasBaixas('cancelada', '100.00', '0.00', 0)).toBe('cancelada');
    expect(situacaoPelasBaixas('renegociada', '100.00', '40.00', 1)).toBe('renegociada');
  });

  it('a baixa que só pagou juros e multa (abatido zero) deixa a parcela Parcial, e o estorno dela, Em aberto', () => {
    // R$ 100,00 atrasada com R$ 8,00 de juros sugeridos: o cliente paga R$ 5,00, gravados nos juros (abatido 0).
    const baixa: BaixaResumo = {
      dataPagamento: '2026-12-30',
      valorPago: '5.00',
      ...limitarJurosMulta({ juros: '8.00', multa: '2.00' }, '5.00', '0'),
      desconto: '0',
    };
    const r = resumoBaixas('100.00', [baixa]);
    expect(r).toMatchObject({ saldo: '100.00', valorPago: '0.00', baixasValidas: 1 });
    expect(situacaoPelasBaixas('em_aberto', '100.00', r.valorPago, r.baixasValidas)).toBe('parcial');
    expect(situacaoPelasBaixas('boleto_enviado', '100.00', r.valorPago, r.baixasValidas)).toBe('parcial');
    const depois = resumoBaixas('100.00', [{ ...baixa, estornada: true }]);
    expect(situacaoPelasBaixas('parcial', '100.00', depois.valorPago, depois.baixasValidas)).toBe(
      'em_aberto',
    );
  });
});
