import { describe, expect, it } from 'vitest';
import {
  corpoConferencia,
  itemTransferenciaParaApi,
  novaLinhaTransferencia,
} from '../../paginas/estoques/transferenciaItens';
import { errosLinhaMassa, novaLinhaMassa } from '../../paginas/produtos/cadastroMassa';
import { dataDaGrade, erroNumero, lerDecimal, semAmbiguidade, textoDecimal } from './decimal';

describe('decimais digitados', () => {
  it('o milhar com ponto e sem vírgula não é lido (era 1,5); com vírgula, sem ponto ou com zero à esquerda é', () => {
    for (const t of ['1.500', '12.000', '1.500.000', '-1.500', ' 1.000 ']) {
      expect(lerDecimal(t), t).toBeNull();
      expect(textoDecimal(t), t).toBeNull();
    }
    expect(textoDecimal('1.500,00')).toBe('1500.00');
    expect(textoDecimal('1500')).toBe('1500');
    expect(textoDecimal('1,500')).toBe('1.500');
    expect(textoDecimal('0.500')).toBe('0.500');
    expect(textoDecimal('1.5')).toBe('1.5');
    expect(lerDecimal('3.49')).toBe(3.49);
  });

  it('a mensagem diz como escrever o número; os outros erros mantêm a do campo', () => {
    expect(erroNumero('1.500', 'x')).toBe(
      'Escreva 1500 (sem o ponto de milhar) ou 1,500 (com casas decimais)',
    );
    expect(erroNumero('1.500.000', 'x')).toBe('Escreva 1500000, sem o ponto de milhar');
    expect(erroNumero('abc', 'Quantidade inválida')).toBe('Quantidade inválida');
  });

  it('o "1,234" já resolvido vai com a vírgula: não é recusado como mil', () => {
    expect(semAmbiguidade('1.234')).toBe('1,234');
    expect(semAmbiguidade('1.5')).toBe('1.5');
    expect(semAmbiguidade(null)).toBeNull();
    expect(itemTransferenciaParaApi({ ...novaLinhaTransferencia(), quantidade: '1,234' }).quantidade).toBe(
      '1,234',
    );
    expect(
      corpoConferencia([{ chave: 'a', item: { id: 'a' } as never, recebida: '12,5' }], 1).itens[0],
    ).toMatchObject({ quantidadeRecebida: '12.5' });
  });

  it('o número no campo de data é data inválida, e não vazio', () => {
    for (const t of ['1.000', '12.122', '31/02/2026']) expect(dataDaGrade(t), t).toBeUndefined();
    expect(dataDaGrade('  ')).toBeNull();
    expect(dataDaGrade('05/11/2026')).toBe('2026-11-05');
  });

  it('a grade do cadastro em massa destaca o campo ambíguo', () => {
    const e = errosLinhaMassa(
      { ...novaLinhaMassa('un'), nome: 'AGUA FICTICIA', precoVenda: '1.200', estoque: '1.000' },
      { marcas: [], podeCriarMarca: true, estoqueTemLoja: true, fracaoDaUnidade: () => false },
    );
    expect(e.precoVenda).toContain('Escreva 1200');
    expect(e.estoque).toContain('Escreva 1000');
  });
});
