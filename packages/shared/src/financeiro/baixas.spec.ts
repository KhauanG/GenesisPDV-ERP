import { describe, expect, it } from 'vitest';
import { renderizarTemplate, variaveisSemValor } from '../templates.js';
import { contaCorrenteValeNaLoja, valoresDoRecibo, type ReciboBaixa } from './baixas.js';

const RECIBO: ReciboBaixa = {
  baixaId: '01a1f400-0000-7000-8000-000000000001',
  tipo: 'receber',
  lojaId: '01a1f400-0000-7000-8000-000000000002',
  pessoaNome: 'Maria Exemplo',
  pessoaDocumento: '12345678909',
  contaCodigo: 42,
  contaDescricao: 'Caderneta de dezembro',
  parcelaNumero: 1,
  quantidadeParcelas: 3,
  vencimento: '2026-12-10',
  valorParcela: '100.00',
  saldoRestante: '0.00',
  dataPagamento: '2026-12-30',
  valorPago: '1234.56',
  juros: '1.33',
  multa: '2.00',
  desconto: '0.00',
  formaDescricao: 'PIX',
  contaCorrenteDescricao: 'Caixa – Loja Centro',
  estornada: false,
};

describe('recibo da baixa (F4-B8)', () => {
  it('formata a pessoa, a parcela e a baixa em R$ e dd/mm/aaaa', () => {
    const { valores } = valoresDoRecibo(RECIBO, { 'empresa.nome_fantasia': 'Empresa Exemplo' });
    expect(valores).toMatchObject({
      'empresa.nome_fantasia': 'Empresa Exemplo',
      'pessoa.nome': 'Maria Exemplo',
      'pessoa.documento': '123.456.789-09',
      'conta.descricao': 'Caderneta de dezembro',
      'parcela.numero': '1/3',
      'parcela.vencimento': '10/12/2026',
      'parcela.valor': 'R$ 100,00',
      'parcela.saldo_restante': 'R$ 0,00',
      'baixa.valor': 'R$ 1.234,56',
      'baixa.data': '30/12/2026',
      'baixa.juros': 'R$ 1,33',
      'baixa.multa': 'R$ 2,00',
      'baixa.desconto': 'R$ 0,00',
      'baixa.forma': 'PIX',
      'baixa.conta_corrente': 'Caixa – Loja Centro',
    });
  });

  it('preenche todas as variáveis do catálogo do recibo, e a estornada sai marcada', () => {
    const conteudo =
      '<p>{{pessoa.nome}} {{pessoa.documento}} {{conta.descricao}} {{parcela.numero}} {{parcela.vencimento}} ' +
      '{{parcela.valor}} {{parcela.saldo_restante}} {{baixa.valor}} {{baixa.data}} {{baixa.juros}} {{baixa.multa}} ' +
      '{{baixa.desconto}} {{baixa.forma}} {{baixa.conta_corrente}}</p>';
    expect(variaveisSemValor('recibo_receber', conteudo, valoresDoRecibo(RECIBO))).toEqual([]);
    const html = renderizarTemplate(
      'recibo_pagar',
      '<p>{{conta.descricao}}</p>',
      valoresDoRecibo({ ...RECIBO, tipo: 'pagar', contaDescricao: 'Aluguel <loja>', estornada: true }),
    );
    expect(html).toBe('<p>Aluguel &lt;loja&gt; (ESTORNADA)</p>');
  });

  it('a conta corrente da baixa: a da loja da conta ou a da empresa', () => {
    expect(contaCorrenteValeNaLoja({ lojaId: null }, 'a')).toBe(true);
    expect(contaCorrenteValeNaLoja({ lojaId: 'a' }, 'a')).toBe(true);
    expect(contaCorrenteValeNaLoja({ lojaId: 'b' }, 'a')).toBe(false);
  });
});
