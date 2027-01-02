import { dec } from '@genesis/shared';
import { describe, expect, it } from 'vitest';
import { classificacaoBaixa, classificacaoDescontoParcela, type ContaClassificada } from './classificacao.js';

const receber: ContaClassificada = { tipo: 'receber', origem: 'manual', planoContasId: 'plano-receita' };
const pagar: ContaClassificada = { tipo: 'pagar', origem: 'manual', planoContasId: 'plano-despesa' };
const soma = (partes: { valor: string }[]) =>
  partes.reduce((s, p) => s.plus(dec(p.valor)), dec(0)).toFixed(2);

describe('classificacaoBaixa (plano › Padrões, "Classificação para a DRE")', () => {
  it('a baixa sem juros nem desconto é só o principal, no plano da conta', () => {
    expect(
      classificacaoBaixa({ valorPago: '100.00', juros: '0', multa: '0', desconto: '0' }, receber),
    ).toEqual([{ parte: 'principal', valor: '100.00', plano: { planoContasId: 'plano-receita' } }]);
  });

  it('receber: juros e multa em juros_recebidos, o desconto concedido negativo; a soma é o valor pago', () => {
    const partes = classificacaoBaixa(
      { valorPago: '105.00', juros: '3.00', multa: '2.00', desconto: '1.00' },
      receber,
    );
    expect(partes).toEqual([
      { parte: 'principal', valor: '101.00', plano: { planoContasId: 'plano-receita' } },
      { parte: 'juros', valor: '3.00', plano: { chaveSistema: 'juros_recebidos' } },
      { parte: 'multa', valor: '2.00', plano: { chaveSistema: 'juros_recebidos' } },
      { parte: 'desconto', valor: '-1.00', plano: { chaveSistema: 'descontos_concedidos' } },
    ]);
    expect(soma(partes)).toBe('105.00');
  });

  it('pagar: juros e multa em juros_pagos, o desconto obtido em descontos_obtidos', () => {
    const partes = classificacaoBaixa(
      { valorPago: '48.00', juros: '1.00', multa: '0', desconto: '3.00' },
      pagar,
    );
    expect(partes.map((p) => [p.parte, p.valor, p.plano])).toEqual([
      ['principal', '50.00', { planoContasId: 'plano-despesa' }],
      ['juros', '1.00', { chaveSistema: 'juros_pagos' }],
      ['desconto', '-3.00', { chaveSistema: 'descontos_obtidos' }],
    ]);
  });

  it('a baixa que ficou só nos juros (o abatido zero) não tem principal', () => {
    const partes = classificacaoBaixa(
      { valorPago: '5.00', juros: '5.00', multa: '0', desconto: '0' },
      receber,
    );
    expect(partes).toEqual([{ parte: 'juros', valor: '5.00', plano: { chaveSistema: 'juros_recebidos' } }]);
  });

  it('o estorno dá as mesmas partes com o sinal trocado', () => {
    const partes = classificacaoBaixa(
      { valorPago: '-105.00', juros: '-3.00', multa: '-2.00', desconto: '-1.00' },
      receber,
    );
    expect(partes.map((p) => p.valor)).toEqual(['-101.00', '-3.00', '-2.00', '1.00']);
    expect(soma(partes)).toBe('-105.00');
  });
});

describe('classificacaoDescontoParcela (a taxa do cartão fica na parcela)', () => {
  it('a parcela de cartão da venda: o desconto é a taxa da adquirente (taxas_cartao)', () => {
    const venda: ContaClassificada = { tipo: 'receber', origem: 'venda', planoContasId: 'vendas' };
    expect(classificacaoDescontoParcela({ desconto: '2.50', tipoForma: 'cartao_credito' }, venda)).toEqual({
      parte: 'taxa',
      valor: '-2.50',
      plano: { chaveSistema: 'taxas_cartao' },
    });
    expect(
      classificacaoDescontoParcela({ desconto: '1.00', tipoForma: 'cartao_debito' }, venda)?.plano,
    ).toEqual({
      chaveSistema: 'taxas_cartao',
    });
  });

  it('a parcela de vale-alimentação e refeição da venda: o desconto é a taxa do emissor (taxas_cartao)', () => {
    const venda: ContaClassificada = { tipo: 'receber', origem: 'venda', planoContasId: 'vendas' };
    for (const tipoForma of ['vale_alimentacao', 'vale_refeicao'])
      expect(classificacaoDescontoParcela({ desconto: '6.00', tipoForma }, venda)).toEqual({
        parte: 'taxa',
        valor: '-6.00',
        plano: { chaveSistema: 'taxas_cartao' },
      });
    // O vale-compra não é de emissor: o desconto da parcela é um desconto concedido.
    expect(classificacaoDescontoParcela({ desconto: '1.00', tipoForma: 'vale' }, venda)?.parte).toBe(
      'desconto',
    );
  });

  it('o recebimento de crediário com cartão também é taxa; a parcela sem cartão e a manual, desconto', () => {
    const crediario: ContaClassificada = {
      tipo: 'receber',
      origem: 'recebimento_crediario',
      planoContasId: 'x',
    };
    expect(
      classificacaoDescontoParcela({ desconto: '1.00', tipoForma: 'cartao_credito' }, crediario)?.parte,
    ).toBe('taxa');
    const venda: ContaClassificada = { tipo: 'receber', origem: 'venda', planoContasId: 'vendas' };
    expect(classificacaoDescontoParcela({ desconto: '1.00', tipoForma: 'crediario' }, venda)?.plano).toEqual({
      chaveSistema: 'descontos_concedidos',
    });
    expect(
      classificacaoDescontoParcela({ desconto: '1.00', tipoForma: 'cartao_credito' }, receber)?.parte,
    ).toBe('desconto');
    expect(classificacaoDescontoParcela({ desconto: '4.00', tipoForma: null }, pagar)?.plano).toEqual({
      chaveSistema: 'descontos_obtidos',
    });
  });

  it('sem desconto na parcela, nenhuma parte', () => {
    expect(
      classificacaoDescontoParcela({ desconto: '0.00', tipoForma: 'cartao_credito' }, receber),
    ).toBeNull();
  });
});
