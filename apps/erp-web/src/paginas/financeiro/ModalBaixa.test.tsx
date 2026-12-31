/**
 * Os modais da baixa (ERP 14.4; F4-B8; README do ERP › decisão 141): a sugestão pela data (juros, multa, Valor pago e
 * os padrões), o máximo calculado em decimal (saldo + juros + multa − desconto; o que passa dele não vai à API), a baixa
 * parcial com o saldo que fica, os juros e a multa apagados indo como zero (não como a sugestão), a troca da data que
 * refaz a sugestão sem mexer na conta corrente escolhida, a conta corrente só da loja da conta, o recibo impresso depois
 * de gravar, o lote pelo
 * saldo de cada parcela (a soma em decimal e a conta corrente que vale em todas as lojas), a compensação com o crédito
 * do cliente e o estorno com o motivo obrigatório.
 */
import type { BaixaGravadaResposta, OpcoesBaixa, ReciboBaixa, SugestaoBaixaParcela } from '@genesis/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { ModalBaixa, type ParcelaParaBaixa } from './ModalBaixa';
import { ModalEstorno } from './ModalEstorno';

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-${n.toString().padStart(12, '0')}`;
const LOJA_1 = '01928f3a-0000-7000-8000-0000000000b1';
const LOJA_2 = '01928f3a-0000-7000-8000-0000000000b2';
const LOJAS = [
  { id: LOJA_1, codigo: 1, nome: 'Loja Centro', ativa: true },
  { id: LOJA_2, codigo: 2, nome: 'Loja Bairro', ativa: true },
];
const CAIXA_1 = id(1);
const CAIXA_2 = id(2);
const COFRE = id(3);
const PIX = id(4);
const PARCELA = id(10);
const BAIXA = id(20);

const OPCOES: OpcoesBaixa = {
  contasCorrentes: [
    { id: CAIXA_1, descricao: 'Caixa – Loja Centro', lojaId: LOJA_1 },
    { id: CAIXA_2, descricao: 'Caixa – Loja Bairro', lojaId: LOJA_2 },
    { id: COFRE, descricao: 'Cofre da empresa', lojaId: null },
  ],
  formas: [{ id: PIX, descricao: 'PIX' }],
} as OpcoesBaixa;

const PARCELA_LINHA: ParcelaParaBaixa = {
  parcelaId: PARCELA,
  lojaId: LOJA_1,
  contaCodigo: 7,
  numero: 1,
  quantidadeParcelas: 1,
  saldo: '100.00',
};

const SUGESTAO: SugestaoBaixaParcela = {
  parcelaId: PARCELA,
  contaId: id(11),
  contaCodigo: 7,
  tipo: 'receber',
  descricao: 'Venda no crediário',
  pessoaId: id(12),
  pessoaNome: 'CLIENTE TESTE',
  lojaId: LOJA_1,
  numero: 1,
  quantidadeParcelas: 1,
  vencimento: '2026-12-01',
  valorLiquido: '100.00',
  valorPago: '0.00',
  saldo: '100.00',
  situacao: 'em_aberto',
  versao: 3,
  dataPagamento: '2026-12-21',
  juros: '2.00',
  multa: '2.00',
  diasJuros: 20,
  valorQuitacao: '104.00',
  contaCorrentePadraoId: CAIXA_1,
  formaPagamentoPadraoId: null,
  creditos: [],
};

const GRAVADA: BaixaGravadaResposta = {
  baixaId: BAIXA,
  parcelaId: PARCELA,
  contaId: id(11),
  valorPago: '104.00',
  juros: '2.00',
  multa: '2.00',
  desconto: '0.00',
  valorAbatido: '100.00',
  situacao: 'quitada',
  saldo: '0.00',
};

const RECIBO: ReciboBaixa = {
  baixaId: BAIXA,
  tipo: 'receber',
  lojaId: LOJA_1,
  pessoaNome: 'CLIENTE TESTE',
  pessoaDocumento: null,
  contaCodigo: 7,
  contaDescricao: 'Venda no crediário',
  parcelaNumero: 1,
  quantidadeParcelas: 1,
  vencimento: '2026-12-01',
  valorParcela: '100.00',
  saldoRestante: '0.00',
  dataPagamento: '2026-12-21',
  valorPago: '104.00',
  juros: '2.00',
  multa: '2.00',
  desconto: '0.00',
  formaDescricao: null,
  contaCorrenteDescricao: 'Caixa – Loja Centro',
  estornada: false,
};

function montar({
  parcelas = [PARCELA_LINHA],
  sugestao = SUGESTAO,
  respostas = {},
}: {
  parcelas?: ParcelaParaBaixa[];
  /** A sugestão, ou uma por data (o `?data=` que o modal manda). */
  sugestao?: SugestaoBaixaParcela | ((data: string | null) => SugestaoBaixaParcela);
  respostas?: { baixar?: { status: number; corpo: unknown } };
} = {}) {
  const aoFechar = vi.fn();
  const aoGravar = vi.fn();
  const api = simularApi(
    ...rotasSessao({ permissoes: ['contas_receber.baixar'], lojas: LOJAS, todasLojas: true }),
    ({ url }) => (url.pathname === '/api/contas-receber/opcoes-baixa' ? { corpo: OPCOES } : undefined),
    ({ url }) =>
      url.pathname === `/api/contas-receber/parcelas/${PARCELA}/sugestao-baixa`
        ? { corpo: typeof sugestao === 'function' ? sugestao(url.searchParams.get('data')) : sugestao }
        : undefined,
    ({ url, metodo }) =>
      metodo === 'POST' && url.pathname === `/api/contas-receber/parcelas/${PARCELA}/baixar`
        ? (respostas.baixar ?? { status: 201, corpo: GRAVADA })
        : undefined,
    ({ url, metodo }) =>
      metodo === 'POST' && url.pathname === `/api/contas-receber/parcelas/${PARCELA}/compensar`
        ? { status: 201, corpo: { baixa: GRAVADA, baixaCredito: { ...GRAVADA, baixaId: id(21) } } }
        : undefined,
    ({ url, metodo }) =>
      metodo === 'POST' && url.pathname === '/api/contas-receber/baixar-lote'
        ? { status: 201, corpo: { baixas: [GRAVADA, GRAVADA], total: '0.30' } }
        : undefined,
    ({ url }) =>
      url.pathname === `/api/contas-receber/baixas/${BAIXA}/recibo` ? { corpo: RECIBO } : undefined,
    ({ url }) =>
      url.pathname === '/api/templates-documentos/padrao' && url.searchParams.get('tipo') === 'recibo_receber'
        ? {
            corpo: {
              template: {
                id: 't1',
                tipo: 'recibo_receber',
                formato: 'html',
                conteudo: '<p>Recebi de {{pessoa.nome}} {{baixa.valor}}</p>',
              },
              valoresBase: {},
              fuso: 'America/Sao_Paulo',
              emUso: true,
            },
          }
        : undefined,
  );
  renderizarComSessao(
    <ModalBaixa tipo="receber" parcelas={parcelas} aoFechar={aoFechar} aoGravar={aoGravar} />,
  );
  const posts = () =>
    api.chamadas.filter((c) => c.metodo === 'POST' && !c.url.pathname.startsWith('/api/auth'));
  return { ...api, aoFechar, aoGravar, posts };
}

const campo = (nome: string | RegExp) => screen.getByRole('textbox', { name: nome });

describe('<ModalBaixa> uma parcela (F4-B8)', () => {
  it('o pronto: sugere 2,00 + 2,00, recusa 150,00 pelo máximo de 104,00, quita e imprime o recibo', async () => {
    const u = userEvent.setup();
    const escrever = vi.fn();
    const janela = {
      document: { write: escrever, close: vi.fn() },
      focus: vi.fn(),
      print: vi.fn(),
      close: vi.fn(),
    };
    vi.stubGlobal(
      'open',
      vi.fn(() => janela),
    );
    const { posts, aoGravar, chamadas } = montar();
    expect(await screen.findByTestId('baixa-resumo')).toHaveTextContent('(20 dias de atraso)');
    await waitFor(() => expect(campo('Valor pago')).toHaveValue('104,00'));
    expect(campo('Juros')).toHaveValue('2,00');
    expect(campo('Multa')).toHaveValue('2,00');
    expect(screen.getByText(/Máximo R\$ 104,00/)).toBeInTheDocument();
    // A conta corrente: a "Caixa – loja" como padrão, e só as que valem na loja da conta.
    expect(screen.getByRole('combobox', { name: 'Conta corrente' })).toHaveValue('Caixa – Loja Centro');
    await u.click(screen.getByRole('combobox', { name: 'Conta corrente' }));
    const opcoes = (await screen.findAllByRole('option', { hidden: true })).map((o) => o.textContent);
    expect(opcoes).toContain('Cofre da empresa');
    expect(opcoes).not.toContain('Caixa – Loja Bairro');
    await u.keyboard('{Escape}');

    await u.clear(campo('Valor pago'));
    await u.type(campo('Valor pago'), '150,00');
    expect(screen.getByText('O valor passa do máximo (R$ 104,00)')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Receber' }));
    expect(posts()).toHaveLength(0);

    await u.clear(campo('Valor pago'));
    await u.type(campo('Valor pago'), '104,00');
    await u.click(screen.getByRole('checkbox', { name: 'Imprimir recibo' }));
    await u.click(screen.getByRole('button', { name: 'Receber' }));
    await waitFor(() => expect(aoGravar).toHaveBeenCalled());
    expect(posts()[0]!.corpo).toMatchObject({
      versao: 3,
      valorPago: '104.00',
      juros: '2.00',
      multa: '2.00',
      desconto: '0.00',
      contaCorrenteId: CAIXA_1,
      imprimirRecibo: true,
    });
    await waitFor(() => expect(escrever).toHaveBeenCalled());
    expect(escrever.mock.calls[0]![0]).toContain('<p>Recebi de CLIENTE TESTE R$ 104,00</p>');
    expect(chamadas.some((c) => c.url.pathname === `/api/contas-receber/baixas/${BAIXA}/recibo`)).toBe(true);
  }, 30_000);

  it('o máximo é calculado em decimal: 100,10 + 0,20 aceita 100,30 (no número, 100,30000000000001)', async () => {
    const u = userEvent.setup();
    const { posts } = montar({
      sugestao: { ...SUGESTAO, saldo: '100.10', juros: '0.20', multa: '0.00', valorQuitacao: '100.30' },
    });
    await waitFor(() => expect(campo('Valor pago')).toHaveValue('100,30'));
    expect(screen.queryByText(/passa do máximo/)).not.toBeInTheDocument();
    // O desconto baixa o máximo: 100,10 + 0,20 − 0,30 = 100,00.
    await u.clear(campo('Desconto'));
    await u.type(campo('Desconto'), '0,30');
    expect(screen.getByText('O valor passa do máximo (R$ 100,00)')).toBeInTheDocument();
    await u.clear(campo('Desconto'));
    await u.type(campo('Desconto'), '0');
    await u.click(screen.getByRole('button', { name: 'Receber' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.corpo).toMatchObject({ valorPago: '100.30', juros: '0.20', multa: '0.00' });
  }, 30_000);

  it('o valor menor é baixa parcial e mostra o saldo que fica; o erro da API aparece no modal', async () => {
    const u = userEvent.setup();
    const { aoFechar, posts } = montar({
      respostas: {
        baixar: {
          status: 422,
          corpo: { codigo: 'PARCELA_QUITADA', mensagem: 'A parcela já está quitada.' },
        },
      },
    });
    await waitFor(() => expect(campo('Valor pago')).toHaveValue('104,00'));
    await u.clear(campo('Valor pago'));
    await u.type(campo('Valor pago'), '50,00');
    expect(screen.getByTestId('baixa-parcial')).toHaveTextContent('fica R$ 54,00 em aberto');
    // Menor que os juros e a multa: o contrato recusa (o abatido seria negativo) sem ir à API.
    await u.clear(campo('Valor pago'));
    await u.type(campo('Valor pago'), '3,00');
    expect(screen.getByText('Os juros e a multa passam do valor pago')).toBeInTheDocument();
    expect(screen.queryByTestId('baixa-parcial')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Receber' }));
    expect(posts()).toHaveLength(0);
    await u.clear(campo('Valor pago'));
    await u.type(campo('Valor pago'), '50,00');
    await u.click(screen.getByRole('button', { name: 'Receber' }));
    expect(await screen.findByText('A parcela já está quitada.')).toBeInTheDocument();
    expect(aoFechar).not.toHaveBeenCalled();
  }, 30_000);

  it('os juros e a multa apagados vão como zero (o que a tela mostra), não como a sugestão da API', async () => {
    const u = userEvent.setup();
    const { posts } = montar();
    await waitFor(() => expect(campo('Juros')).toHaveValue('2,00'));
    await u.clear(campo('Juros'));
    await u.clear(campo('Multa'));
    // A tela conta o vazio como zero: o máximo é o saldo, e 100,00 quita.
    expect(screen.getByText(/Máximo R\$ 100,00/)).toBeInTheDocument();
    await u.clear(campo('Valor pago'));
    await u.type(campo('Valor pago'), '100,00');
    expect(screen.queryByTestId('baixa-parcial')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Receber' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.corpo).toMatchObject({ valorPago: '100.00', juros: '0.00', multa: '0.00' });
  }, 30_000);

  it('trocar a data refaz os juros, a multa e o Valor pago, sem mexer na conta corrente escolhida', async () => {
    const u = userEvent.setup();
    const { posts, chamadas } = montar({
      sugestao: (data) =>
        data === '2026-12-11'
          ? { ...SUGESTAO, dataPagamento: data, juros: '1.00', diasJuros: 10, valorQuitacao: '103.00' }
          : SUGESTAO,
    });
    await waitFor(() => expect(campo('Valor pago')).toHaveValue('104,00'));
    await u.click(screen.getByRole('combobox', { name: 'Conta corrente' }));
    await u.click(await screen.findByRole('option', { name: 'Cofre da empresa', hidden: true }));
    expect(screen.getByRole('combobox', { name: 'Conta corrente' })).toHaveValue('Cofre da empresa');

    fireEvent.change(screen.getByLabelText(/Data do pagamento/), { target: { value: '2026-12-11' } });
    await waitFor(() => expect(campo('Valor pago')).toHaveValue('103,00'));
    expect(campo('Juros')).toHaveValue('1,00');
    expect(campo('Multa')).toHaveValue('2,00');
    expect(screen.getByTestId('baixa-resumo')).toHaveTextContent('(10 dias de atraso)');
    expect(screen.getByRole('combobox', { name: 'Conta corrente' })).toHaveValue('Cofre da empresa');
    expect(
      chamadas.some(
        (c) => c.url.pathname.endsWith('/sugestao-baixa') && c.url.searchParams.get('data') === '2026-12-11',
      ),
    ).toBe(true);

    await u.click(screen.getByRole('button', { name: 'Receber' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.corpo).toMatchObject({
      dataPagamento: '2026-12-11',
      valorPago: '103.00',
      juros: '1.00',
      multa: '2.00',
      contaCorrenteId: COFRE,
    });
  }, 30_000);

  it('a compensação com o crédito do cliente: sem conta corrente, até o saldo do crédito', async () => {
    const u = userEvent.setup();
    const { posts } = montar({
      sugestao: {
        ...SUGESTAO,
        creditos: [
          {
            parcelaId: id(30),
            contaId: id(31),
            contaCodigo: 9,
            descricao: 'Crédito do cliente',
            numero: 1,
            quantidadeParcelas: 1,
            saldo: '60.00',
            lojaId: LOJA_1,
            lojaNome: 'Loja Centro',
            versao: 0,
          },
        ],
      },
    });
    await waitFor(() => expect(campo('Valor pago')).toHaveValue('104,00'));
    await u.click(screen.getByRole('radio', { name: 'Crédito do cliente' }));
    expect(screen.queryByRole('combobox', { name: 'Conta corrente' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('combobox', { name: 'Crédito do cliente' }));
    await u.click(await screen.findByRole('option', { name: /Conta 9/, hidden: true }));
    expect(campo('Valor compensado')).toHaveValue('60,00');
    await u.clear(campo('Valor compensado'));
    await u.type(campo('Valor compensado'), '61,00');
    expect(screen.getByText('O valor passa do máximo (R$ 60,00)')).toBeInTheDocument();
    await u.clear(campo('Valor compensado'));
    await u.type(campo('Valor compensado'), '60,00');
    await u.click(screen.getByRole('button', { name: 'Compensar' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.url.pathname).toBe(`/api/contas-receber/parcelas/${PARCELA}/compensar`);
    expect(posts()[0]!.corpo).toMatchObject({ creditoParcelaId: id(30), valor: '60.00', versao: 3 });
    expect(posts()[0]!.corpo).not.toHaveProperty('contaCorrenteId');
  }, 30_000);
});

describe('<ModalBaixa> várias parcelas (Quitar selecionadas)', () => {
  it('a soma dos saldos em decimal, a conta corrente que vale em todas as lojas e uma baixa por parcela', async () => {
    const u = userEvent.setup();
    const { posts, aoGravar } = montar({
      parcelas: [
        { ...PARCELA_LINHA, saldo: '0.10' },
        {
          ...PARCELA_LINHA,
          parcelaId: id(40),
          lojaId: LOJA_2,
          numero: 2,
          quantidadeParcelas: 2,
          saldo: '0.20',
        },
      ],
    });
    expect(await screen.findByTestId('lote-resumo')).toHaveTextContent(
      '2 parcelas, pelo saldo de cada uma: total R$ 0,30',
    );
    // Só o cofre (sem loja) vale nas duas lojas, e já vem escolhido.
    expect(screen.getByRole('combobox', { name: 'Conta corrente' })).toHaveValue('Cofre da empresa');
    await u.click(screen.getByRole('button', { name: 'Quitar 2 parcelas' }));
    await waitFor(() => expect(aoGravar).toHaveBeenCalled());
    expect(posts()[0]!.corpo).toMatchObject({ parcelaIds: [PARCELA, id(40)], contaCorrenteId: COFRE });
  }, 30_000);
});

describe('<ModalEstorno> (F4-B8)', () => {
  function montarEstorno(
    resposta: { status: number; corpo: unknown },
    origem: 'manual' | 'compensacao' = 'manual',
  ) {
    const aoFechar = vi.fn();
    const api = simularApi(
      ...rotasSessao({ permissoes: ['contas_receber.estornar'], lojas: LOJAS, todasLojas: true }),
      ({ url, metodo }) =>
        metodo === 'POST' && url.pathname === `/api/contas-receber/baixas/${BAIXA}/estornar`
          ? resposta
          : undefined,
    );
    renderizarComSessao(
      <ModalEstorno
        tipo="receber"
        baixa={{ id: BAIXA, valorPago: '104.00', dataPagamento: '2026-12-21', origem }}
        aoFechar={aoFechar}
      />,
    );
    return { ...api, aoFechar };
  }

  it('o motivo é obrigatório; estornado, fecha', async () => {
    const u = userEvent.setup();
    const { chamadas, aoFechar } = montarEstorno({
      status: 200,
      corpo: {
        estornoId: id(50),
        parcelaId: PARCELA,
        situacao: 'em_aberto',
        saldo: '100.00',
        baixasEstornadas: [BAIXA],
      },
    });
    expect(await screen.findByText(/Estornar a baixa de R\$ 104,00 de 21\/12\/2026/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Estornar' }));
    expect(await screen.findByText('Informe o motivo (pelo menos 3 letras)')).toBeInTheDocument();
    expect(chamadas.filter((c) => c.url.pathname.endsWith('/estornar'))).toHaveLength(0);
    await u.type(screen.getByRole('textbox', { name: 'Motivo do estorno' }), 'Cheque devolvido');
    await u.click(screen.getByRole('button', { name: 'Estornar' }));
    await waitFor(() => expect(aoFechar).toHaveBeenCalled());
    expect(chamadas.find((c) => c.url.pathname.endsWith('/estornar'))!.corpo).toEqual({
      motivo: 'Cheque devolvido',
    });
  }, 30_000);

  it('a baixa automática: a recusa da API aparece no modal; a compensação avisa que o crédito volta', async () => {
    const u = userEvent.setup();
    const { aoFechar } = montarEstorno(
      {
        status: 422,
        corpo: {
          codigo: 'ORIGEM_AUTOMATICA',
          mensagem: 'Esta baixa foi gerada pela venda: desfaça pela venda.',
        },
      },
      'compensacao',
    );
    expect(await screen.findByTestId('estorno-compensacao')).toBeInTheDocument();
    await u.type(screen.getByRole('textbox', { name: 'Motivo do estorno' }), 'Lançado errado');
    await u.click(screen.getByRole('button', { name: 'Estornar' }));
    expect(
      await screen.findByText('Esta baixa foi gerada pela venda: desfaça pela venda.'),
    ).toBeInTheDocument();
    expect(aoFechar).not.toHaveBeenCalled();
  }, 30_000);
});
