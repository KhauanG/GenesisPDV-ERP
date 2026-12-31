import { describe, expect, it } from 'vitest';
import {
  alteracaoContaSchema,
  avisoCodigoPagamento,
  edicaoDaOrigem,
  filtroContasSchema,
  gravacaoContaSchema,
  formaAceitaNaConta,
  mesDaData,
  planoAceitoNaConta,
  preenchimentoPeloCodigo,
  renegociacaoSchema,
  SITUACOES_FILTRO_PADRAO,
  totalRenegociacao,
} from './contas.js';

// Os códigos de pagamento são os inventados de `testes/financeiro/codigos-pagamento.vetores.json` (banco 999).
const LINHA_1234_56 = '99990000040000000123045678901237116920000123456';
const LINHA_TROCADA = '99090000040000000123045678901237116920000123456';
const PIX_45_90 =
  '00020126490014br.gov.bcb.pix0127chave-teste@exemplo.invalid520400005303986540545.905802BR5918LOJA EXEMPLO TESTE6012CIDADE TESTE62180514PEDIDOTESTE12363044D92';
const UUID = '0190a0b0-0000-7000-8000-000000000001';

describe('filtroContasSchema (ERP 14.2, 14.3)', () => {
  it('sem situação: o padrão Em aberto, Atrasada, Parcial; "todas" = sem filtro; a lista separada por vírgula', () => {
    expect(filtroContasSchema.parse({}).situacoes).toEqual([...SITUACOES_FILTRO_PADRAO]);
    expect(filtroContasSchema.parse({ situacoes: 'todas' }).situacoes).toEqual([]);
    expect(filtroContasSchema.parse({ situacoes: 'quitada,renegociada' }).situacoes).toEqual([
      'quitada',
      'renegociada',
    ]);
    expect(filtroContasSchema.safeParse({ situacoes: 'paga' }).success).toBe(false);
  });

  it('a loja de treino fica fora por padrão; o período invertido é recusado', () => {
    const f = filtroContasSchema.parse({ todosVencimentos: 'true' });
    expect(f).toMatchObject({ treino: 'excluir', todosVencimentos: true });
    expect(
      filtroContasSchema.safeParse({ vencimentoInicial: '2027-02-01', vencimentoFinal: '2027-01-31' })
        .success,
    ).toBe(false);
    expect(
      filtroContasSchema.safeParse({ pagamentoInicial: '2027-02-01', pagamentoFinal: '2027-01-31' }).success,
    ).toBe(false);
    expect(filtroContasSchema.safeParse({ origem: 'venda' }).success).toBe(false);
    expect(filtroContasSchema.parse({ origem: 'venda_erp' }).origem).toBe('venda_erp');
  });
});

describe('mesDaData', () => {
  it('o primeiro e o último dia do mês (fevereiro bissexto e não bissexto, dezembro)', () => {
    expect(mesDaData('2027-02-10')).toEqual({ inicio: '2027-02-01', fim: '2027-02-28' });
    expect(mesDaData('2028-02-29')).toEqual({ inicio: '2028-02-01', fim: '2028-02-29' });
    expect(mesDaData('2026-12-31')).toEqual({ inicio: '2026-12-01', fim: '2026-12-31' });
  });
});

describe('edicaoDaOrigem (ERP 14.2, "Origem automática")', () => {
  it('a manual muda tudo e se exclui; a renegociação muda valores mas não se exclui; a NF-e só as datas', () => {
    expect(edicaoDaOrigem('manual')).toEqual({
      valores: true,
      pessoaLoja: true,
      excluir: true,
      cancelar: true,
    });
    expect(edicaoDaOrigem('renegociacao')).toEqual({
      valores: true,
      pessoaLoja: true,
      excluir: false,
      cancelar: true,
    });
    expect(edicaoDaOrigem('nota_entrada')).toEqual({
      valores: false,
      pessoaLoja: false,
      excluir: false,
      cancelar: true,
    });
    expect(edicaoDaOrigem('venda').cancelar).toBe(false);
  });
});

describe('gravação e alteração', () => {
  const base = {
    pessoaId: UUID,
    descricao: 'Aluguel',
    lojaId: UUID,
    planoContasId: UUID,
    dataLancamento: '2027-01-05',
    competencia: '2027-01',
    parcelas: [{ vencimento: '2027-01-10', valor: '1500,00' }],
  };

  it('os anexos sem repetição e a confirmação da duplicidade com o padrão falso', () => {
    const g = gravacaoContaSchema.parse(base);
    expect(g).toMatchObject({ anexoIds: [], confirmarDuplicidade: false });
    expect(gravacaoContaSchema.safeParse({ ...base, anexoIds: [UUID, UUID.toUpperCase()] }).success).toBe(
      false,
    );
  });

  it('a alteração exige a versão e aceita a pessoa nula (a conta da integração sem pessoa)', () => {
    expect(alteracaoContaSchema.safeParse(base).success).toBe(false);
    expect(alteracaoContaSchema.parse({ ...base, versao: 2, pessoaId: null }).pessoaId).toBeNull();
  });
});

describe('renegociação', () => {
  const base = {
    parcelaIds: [UUID],
    descricao: 'Renegociação',
    lojaId: UUID,
    planoContasId: UUID,
    dataLancamento: '2027-01-05',
    competencia: '2027-01',
    parcelas: [{ vencimento: '2027-02-10', valor: '100,00' }],
  };

  it('juros ou desconto, não os dois; o padrão é zero', () => {
    expect(renegociacaoSchema.parse(base)).toMatchObject({ juros: '0.00', desconto: '0.00' });
    expect(renegociacaoSchema.safeParse({ ...base, juros: '1', desconto: '1' }).success).toBe(false);
    expect(renegociacaoSchema.safeParse({ ...base, parcelaIds: [] }).success).toBe(false);
    expect(renegociacaoSchema.safeParse({ ...base, parcelaIds: [UUID, UUID] }).success).toBe(false);
  });

  it('o total: Σ saldos + juros − desconto', () => {
    expect(totalRenegociacao(['70.00', '100.00'], '10.00', '0')).toBe('180.00');
    expect(totalRenegociacao(['70.00', '100.00'], '0', '20.50')).toBe('149.50');
  });
});

describe('avisoCodigoPagamento (ERP 14.5)', () => {
  const hoje = '2026-12-30';
  const parcela = { numero: 2, vencimento: '2027-01-15', valor: '1234.56' };

  it('o boleto que confere não avisa; sem código, nada', () => {
    expect(avisoCodigoPagamento(parcela, LINHA_1234_56, hoje)).toBeNull();
    expect(avisoCodigoPagamento(parcela, '  ', hoje)).toBeNull();
    expect(avisoCodigoPagamento(parcela, null, hoje)).toBeNull();
  });

  it('o valor e o vencimento divergentes; o valor conta o acréscimo e o desconto', () => {
    expect(
      avisoCodigoPagamento({ ...parcela, valor: '1000.00', vencimento: '2027-01-20' }, LINHA_1234_56, hoje),
    ).toBe(
      'Parcela 2: o valor do código é 1234.56 e o da parcela, 1000.00; o vencimento do boleto é 2027-01-15 e o da ' +
        'parcela, 2027-01-20.',
    );
    expect(
      avisoCodigoPagamento(
        { ...parcela, valor: '1200.00', acrescimo: '40.00', desconto: '5.44' },
        LINHA_1234_56,
        hoje,
      ),
    ).toBeNull();
  });

  it('o PIX compara só o valor; o código que não se lê avisa com o motivo', () => {
    expect(
      avisoCodigoPagamento({ ...parcela, valor: '45.90', vencimento: '2027-03-01' }, PIX_45_90, hoje),
    ).toBeNull();
    expect(avisoCodigoPagamento({ ...parcela, valor: '50.00' }, PIX_45_90, hoje)).toContain(
      'o valor do código é 45.90',
    );
    expect(avisoCodigoPagamento(parcela, LINHA_TROCADA, hoje)).toBe(
      'Parcela 2: código de barras/PIX não reconhecido (O dígito verificador do campo 1 do boleto não confere).',
    );
  });
});

describe('planoAceitoNaConta e formaAceitaNaConta (F4-B9: o que o formulário oferece)', () => {
  const plano = {
    tipo: 'despesa' as const,
    natureza: 'analitica' as const,
    ativo: true,
    lojaIds: [] as string[],
  };

  it('o analítico ativo do tipo da conta, ou de passivo, sem restrição ou da loja', () => {
    expect(planoAceitoNaConta(plano, 'pagar', 'L1')).toBe(true);
    expect(planoAceitoNaConta(plano, 'receber', 'L1')).toBe(false);
    expect(planoAceitoNaConta({ ...plano, tipo: 'receita' }, 'receber', 'L1')).toBe(true);
    expect(planoAceitoNaConta({ ...plano, tipo: 'passivo' }, 'receber', 'L1')).toBe(true);
    expect(planoAceitoNaConta({ ...plano, natureza: 'sintetica' }, 'pagar', 'L1')).toBe(false);
    expect(planoAceitoNaConta({ ...plano, ativo: false }, 'pagar', 'L1')).toBe(false);
    expect(planoAceitoNaConta({ ...plano, lojaIds: ['L1'] }, 'pagar', 'L1')).toBe(true);
    expect(planoAceitoNaConta({ ...plano, lojaIds: ['L2'] }, 'pagar', 'L1')).toBe(false);
    // Sem a loja escolhida, só o plano sem restrição.
    expect(planoAceitoNaConta({ ...plano, lojaIds: ['L1'] }, 'pagar', null)).toBe(false);
  });

  it('a forma ativa fora do consumo interno', () => {
    expect(formaAceitaNaConta({ tipoForma: 'pix', ativa: true })).toBe(true);
    expect(formaAceitaNaConta({ tipoForma: 'pix', ativa: false })).toBe(false);
    expect(formaAceitaNaConta({ tipoForma: 'consumo_interno', ativa: true })).toBe(false);
  });
});

describe('preenchimentoPeloCodigo (ERP 14.5: preenche a parcela vazia)', () => {
  const hoje = '2026-12-30';

  it('o boleto preenche o valor e o vencimento vazios; o zero conta como vazio', () => {
    expect(preenchimentoPeloCodigo({ vencimento: '', valor: '' }, LINHA_1234_56, hoje)).toEqual({
      valor: '1234.56',
      vencimento: '2027-01-15',
    });
    expect(preenchimentoPeloCodigo({ vencimento: '', valor: '0,00' }, LINHA_1234_56, hoje)).toEqual({
      valor: '1234.56',
      vencimento: '2027-01-15',
    });
  });

  it('o campo já preenchido fica como está (o divergente é avisado, não trocado)', () => {
    expect(
      preenchimentoPeloCodigo({ vencimento: '2027-01-20', valor: '1.000,00' }, LINHA_1234_56, hoje),
    ).toEqual({});
  });

  it('o PIX preenche só o valor; o código que não se lê e o vazio não preenchem nada', () => {
    expect(preenchimentoPeloCodigo({ vencimento: '', valor: '' }, PIX_45_90, hoje)).toEqual({
      valor: '45.90',
    });
    expect(preenchimentoPeloCodigo({ vencimento: '', valor: '' }, LINHA_TROCADA, hoje)).toEqual({});
    expect(preenchimentoPeloCodigo({ vencimento: '', valor: '' }, '  ', hoje)).toEqual({});
  });
});
