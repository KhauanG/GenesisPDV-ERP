import type { ResumoFinanceiroPessoa, TotaisPessoa } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { ResumoFinanceiroDaPessoa, TotaisDaPessoa } from './ResumoFinanceiroPessoa';

/**
 * As abas "Vendas e Financeiro" e "Total" da ficha da pessoa (Fase 4, F4-B12; README do ERP › decisão 145): o crédito
 * (limite, em aberto, disponível, atraso e os bloqueios), as contas com o link, as últimas vendas (o link só com
 * `vendas.ver`, a baixa interna marcada), os orçamentos, os blocos sem a permissão (`null`) escondidos, o filtro da
 * loja de treino e os totais. Os nomes e valores são inventados.
 */

const PESSOA = '0190a000-0000-7000-8000-0000000000f1';
const LOJAS = [
  { id: 'l1', codigo: 1, nome: 'Loja 1 - Centro', ativa: true, treino: false },
  { id: 'l9', codigo: 9, nome: 'Loja Treino', ativa: true, treino: true },
];

const RESUMO: ResumoFinanceiroPessoa = {
  fornecedor: false,
  credito: {
    limite: '500.00',
    limiteProprio: true,
    emAberto: '100.00',
    disponivel: '400.00',
    atrasado: '100.00',
    maiorAtrasoDias: 40,
    bloqueadaCredito: false,
    bloqueadoPorAtraso: true,
    diasBloqueioAtraso: 30,
    alertaLimite: null,
  },
  contasReceber: {
    quantidade: 1,
    saldo: '100.00',
    atrasado: '100.00',
    itens: [
      {
        parcelaId: 'pa1',
        contaId: 'c1',
        contaCodigo: 7,
        descricao: 'Fiado do balcão',
        documento: 'CAD-1',
        numero: 1,
        quantidadeParcelas: 2,
        vencimento: '2026-11-20',
        valorLiquido: '100.00',
        saldo: '100.00',
        situacaoExibida: 'atrasada',
        diasAtraso: 40,
        lojaNome: 'Loja 1 - Centro',
      },
    ],
  },
  contasPagar: { quantidade: 0, saldo: '0.00', atrasado: '0.00', itens: [] },
  ultimasVendas: [
    {
      id: 'v1',
      numeroExibicao: 'L01-C02-000041',
      data: '2026-12-28',
      lojaNome: 'Loja 1 - Centro',
      total: '10.00',
      status: 'finalizada',
      baixaInterna: true,
    },
    {
      id: 'v2',
      numeroExibicao: 'L01-C02-000040',
      data: '2026-12-21',
      lojaNome: 'Loja 1 - Centro',
      total: '15.00',
      status: 'finalizada',
      baixaInterna: false,
    },
  ],
  orcamentos: [
    {
      id: 'o1',
      codigo: 3,
      data: '2026-12-30',
      validoAte: '2027-01-14',
      lojaNome: 'Loja 1 - Centro',
      total: '10.00',
      situacao: 'aberto',
    },
  ],
  entradas: [],
  lojasParciais: false,
};

const TOTAIS: TotaisPessoa = {
  totalComprado: '135.00',
  totalComprado12Meses: '15.00',
  quantidadeCompras: 2,
  quantidadeCompras12Meses: 1,
  ticketMedio: '67.50',
  primeiraCompra: '2020-06-10',
  ultimaCompra: '2026-12-21',
  produtoMaisComprado: {
    produtoId: 'p1',
    codigo: 2,
    nome: 'FARDO 12 LATAS',
    quantidade: '2.000',
    unidade: 'UN',
    valor: '120.00',
  },
  totalDevolvido: '5.00',
  totalEmAberto: '150.00',
  maiorAtrasoDias: 40,
  lojasParciais: false,
};

function api(permissoes: string[], resumo: ResumoFinanceiroPessoa = RESUMO, totais: TotaisPessoa = TOTAIS) {
  return simularApi(...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: true }), ({ url }) => {
    if (url.pathname === `/api/pessoas/${PESSOA}/resumo-financeiro`) return { corpo: resumo };
    if (url.pathname === `/api/pessoas/${PESSOA}/totais`) return { corpo: totais };
    return undefined;
  });
}

describe('ResumoFinanceiroDaPessoa (F4-B12)', () => {
  it('o crédito, as contas com o link, as últimas vendas e os orçamentos', async () => {
    api(['pessoas.ver', 'vendas.ver', 'contas_receber.ver', 'orcamentos.ver']);
    renderizarComSessao(<ResumoFinanceiroDaPessoa pessoaId={PESSOA} />);
    const credito = await screen.findByTestId('credito-pessoa');
    expect(credito).toHaveTextContent('LimiteR$ 500,00');
    expect(credito).toHaveTextContent('Em abertoR$ 100,00');
    expect(credito).toHaveTextContent('DisponívelR$ 400,00');
    expect(credito).toHaveTextContent('Maior atraso40 dia(s)');
    expect(credito).toHaveTextContent('Atraso acima de 30 dia(s)');
    const receber = screen.getByTestId('contas-receber-pessoa');
    expect(receber).toHaveTextContent('1 parcela(s) · saldo R$ 100,00 · atrasado R$ 100,00');
    expect(within(receber).getByRole('link', { name: '7 - Fiado do balcão' })).toHaveAttribute(
      'href',
      '/financeiro/contas-receber/c1',
    );
    expect(receber).toHaveTextContent('Parcela 1/2 · doc. CAD-1');
    expect(receber).toHaveTextContent('40 dia(s) de atraso');
    // A pessoa não é fornecedor e não tem conta a pagar: o bloco não aparece.
    expect(screen.queryByTestId('contas-pagar-pessoa')).not.toBeInTheDocument();
    const vendas = screen.getByTestId('ultimas-vendas-pessoa');
    expect(within(vendas).getByRole('link', { name: 'L01-C02-000040' })).toHaveAttribute(
      'href',
      '/vendas/v2',
    );
    expect(vendas).toHaveTextContent('baixa interna');
    const orcamentos = screen.getByTestId('orcamentos-pessoa');
    expect(within(orcamentos).getByRole('link', { name: '3' })).toHaveAttribute(
      'href',
      '/vendas/orcamentos/o1',
    );
    expect(screen.queryByTestId('entradas-pessoa')).not.toBeInTheDocument();
  }, 30_000);

  it('o LIMITE_CREDITO_EXCEDIDO aberto (F4-B24) no bloco Crédito, com o link das vendas e sem o da própria pessoa', async () => {
    api(['pessoas.ver', 'contas_receber.ver'], {
      ...RESUMO,
      credito: {
        ...RESUMO.credito!,
        alertaLimite: {
          id: 'al1',
          tipo: 'LIMITE_CREDITO_EXCEDIDO',
          severidade: 'aviso',
          titulo: 'Cliente Cliente Teste acima do limite de crédito',
          mensagem: 'O saldo em aberto (R$ 600,00) passou do limite de crédito (R$ 500,00) em R$ 100,00.',
          lojaNome: 'Loja 1 - Centro',
          criadoEm: '2027-01-02T12:00:00.000Z',
          resolvidoEm: null,
          resolvidoPorNome: null,
          resolucao: null,
          pessoa: { id: PESSOA, nome: 'Cliente Teste' },
          vendas: [{ id: 'v9', numeroExibicao: 'L01-C02-000090' }],
        },
      },
    });
    renderizarComSessao(<ResumoFinanceiroDaPessoa pessoaId={PESSOA} />);
    const credito = await screen.findByTestId('credito-pessoa');
    const alerta = within(credito).getByTestId('alertas-vendas');
    expect(alerta).toHaveTextContent('Cliente acima do limite de crédito');
    expect(alerta).toHaveTextContent('passou do limite de crédito (R$ 500,00) em R$ 100,00');
    expect(within(alerta).getByRole('link', { name: 'L01-C02-000090' })).toHaveAttribute(
      'href',
      '/vendas/v9',
    );
    // O alerta fecha sozinho: sem "Ciente"; o cliente é a própria ficha, sem link.
    expect(within(alerta).queryByRole('button', { name: 'Ciente' })).not.toBeInTheDocument();
    expect(within(alerta).queryByRole('link', { name: /Cliente/ })).not.toBeInTheDocument();
  }, 30_000);

  it('os recebimentos de crediário no caixa com aviso (F4-B25): o crédito gerado, a sessão e o "Ciente"', async () => {
    api(['pessoas.ver', 'contas_receber.ver', 'vendas.ver', 'vendas.cancelar', 'fechamentos_caixa.ver'], {
      ...RESUMO,
      credito: {
        ...RESUMO.credito!,
        alertasRecebimento: [
          {
            id: 'al7',
            tipo: 'RECEBIMENTO_CREDIARIO_A_MAIOR',
            severidade: 'aviso',
            titulo: 'Recebimento de crediário no caixa 02 de Cliente Teste acima do que a nuvem devia',
            mensagem: 'O caixa recebeu R$ 80,00 acima do saldo das parcelas na nuvem.',
            lojaNome: 'Loja 1 - Centro',
            criadoEm: '2027-01-02T12:00:00.000Z',
            resolvidoEm: null,
            resolvidoPorNome: null,
            resolucao: null,
            pessoa: { id: PESSOA, nome: 'Cliente Teste' },
            recebimento: { id: 'rc1', sessaoCaixaId: 'ss1', excedente: '80.00' },
          },
        ],
      },
    });
    renderizarComSessao(<ResumoFinanceiroDaPessoa pessoaId={PESSOA} />);
    const credito = await screen.findByTestId('credito-pessoa');
    const alerta = within(credito).getByTestId('alertas-vendas');
    expect(alerta).toHaveTextContent('Recebimentos de crediário no caixa');
    expect(alerta).toHaveTextContent('Crédito do cliente: R$ 80,00');
    expect(within(alerta).getByRole('link', { name: 'Sessão de caixa' })).toHaveAttribute(
      'href',
      '/financeiro/fechamentos-caixa/ss1',
    );
    expect(within(alerta).getByRole('button', { name: 'Ciente' })).toBeInTheDocument();
    // O cliente é a própria ficha: sem link.
    expect(within(alerta).queryByRole('link', { name: /Cliente/ })).not.toBeInTheDocument();
  }, 30_000);

  it('o recebimento sem `fechamentos_caixa.ver`: o crédito gerado aparece, sem o link da sessão', async () => {
    api(['pessoas.ver', 'contas_receber.ver'], {
      ...RESUMO,
      credito: {
        ...RESUMO.credito!,
        alertasRecebimento: [
          {
            id: 'al8',
            tipo: 'RECEBIMENTO_CREDIARIO_DIVERGENTE',
            severidade: 'info',
            titulo: 'Recebimento de crediário no caixa 02: juros ou saldo diferentes dos da nuvem',
            mensagem: null,
            lojaNome: null,
            criadoEm: '2027-01-02T12:00:00.000Z',
            resolvidoEm: null,
            resolvidoPorNome: null,
            resolucao: null,
            pessoa: { id: PESSOA, nome: 'Cliente Teste' },
            recebimento: { id: 'rc2', sessaoCaixaId: 'ss2', excedente: '0.00' },
          },
        ],
      },
    });
    renderizarComSessao(<ResumoFinanceiroDaPessoa pessoaId={PESSOA} />);
    const credito = await screen.findByTestId('credito-pessoa');
    const alerta = within(credito).getByTestId('alertas-vendas');
    expect(alerta).toHaveTextContent('juros ou saldo diferentes dos da nuvem');
    expect(within(alerta).queryByRole('link', { name: 'Sessão de caixa' })).not.toBeInTheDocument();
    expect(alerta).not.toHaveTextContent('Crédito do cliente:');
  }, 30_000);

  it('sem as permissões: só as últimas vendas, sem o link da venda', async () => {
    api(['pessoas.ver'], {
      ...RESUMO,
      credito: null,
      contasReceber: null,
      contasPagar: null,
      orcamentos: null,
      entradas: null,
      lojasParciais: true,
    });
    renderizarComSessao(<ResumoFinanceiroDaPessoa pessoaId={PESSOA} />);
    const vendas = await screen.findByTestId('ultimas-vendas-pessoa');
    expect(within(vendas).queryByRole('link')).not.toBeInTheDocument();
    expect(vendas).toHaveTextContent('L01-C02-000040');
    expect(screen.queryByTestId('credito-pessoa')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contas-receber-pessoa')).not.toBeInTheDocument();
    expect(screen.queryByTestId('orcamentos-pessoa')).not.toBeInTheDocument();
    expect(screen.getByText('As listas mostram só as suas lojas.')).toBeInTheDocument();
  }, 30_000);

  it('o fornecedor: as contas a pagar e as entradas, mesmo vazias, com o link do recebimento', async () => {
    api(['pessoas.ver', 'contas_pagar.ver', 'recebimentos.ver'], {
      ...RESUMO,
      fornecedor: true,
      credito: null,
      contasReceber: null,
      entradas: [
        {
          tipo: 'recebimento',
          id: 'r1',
          documento: '15',
          data: '2026-12-10',
          lojaNome: 'Loja 1 - Centro',
          valorTotal: '1200.00',
          status: 'movimentado',
        },
      ],
    });
    renderizarComSessao(<ResumoFinanceiroDaPessoa pessoaId={PESSOA} />);
    const pagar = await screen.findByTestId('contas-pagar-pessoa');
    expect(pagar).toHaveTextContent('Nenhuma parcela em aberto.');
    const entradas = screen.getByTestId('entradas-pessoa');
    expect(within(entradas).getByRole('link', { name: 'Recebimento 15' })).toHaveAttribute(
      'href',
      '/estoque/recebimentos/r1',
    );
    expect(entradas).toHaveTextContent('R$ 1.200,00');
    // Quem vê todas as lojas (o Master) não tem a nota dos estoques.
    expect(entradas).not.toHaveTextContent('Só os documentos dos seus estoques');
  }, 30_000);

  it('com lojas restritas, as entradas avisam que seguem os estoques permitidos', async () => {
    api(['pessoas.ver', 'recebimentos.ver'], { ...RESUMO, fornecedor: true, lojasParciais: true });
    renderizarComSessao(<ResumoFinanceiroDaPessoa pessoaId={PESSOA} />);
    const entradas = await screen.findByTestId('entradas-pessoa');
    expect(entradas).toHaveTextContent(
      'Só os documentos dos seus estoques, como nas telas de Recebimentos e de NF-e de entrada.',
    );
    expect(entradas).toHaveTextContent('Nenhuma entrada de mercadoria deste fornecedor.');
  }, 30_000);

  it('o "Incluir loja de treino" pede o resumo com treino=incluir', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(['pessoas.ver']);
    renderizarComSessao(<ResumoFinanceiroDaPessoa pessoaId={PESSOA} />);
    await usuario.click(await screen.findByLabelText('Incluir loja de treino'));
    await waitFor(() =>
      expect(
        chamadas.some(
          (c) =>
            c.url.pathname.endsWith('/resumo-financeiro') && c.url.searchParams.get('treino') === 'incluir',
        ),
      ).toBe(true),
    );
  }, 30_000);
});

describe('TotaisDaPessoa (F4-B12)', () => {
  it('as compras, o ticket médio, o produto mais comprado, o devolvido e o atraso', async () => {
    api(['pessoas.ver', 'contas_receber.ver']);
    renderizarComSessao(<TotaisDaPessoa pessoaId={PESSOA} />);
    const t = await screen.findByTestId('totais-pessoa');
    expect(t).toHaveTextContent('Total compradoR$ 135,00 (2 compra(s))');
    expect(t).toHaveTextContent('Nos últimos 12 mesesR$ 15,00 (1 compra(s))');
    expect(t).toHaveTextContent('Ticket médioR$ 67,50');
    expect(t).toHaveTextContent('Total devolvido (trocas)R$ 5,00');
    expect(t).toHaveTextContent('Primeira compra10/06/2020');
    expect(t).toHaveTextContent('Total em abertoR$ 150,00');
    expect(t).toHaveTextContent('Maior atraso40 dia(s)');
    expect(t).toHaveTextContent('2 - FARDO 12 LATAS · 2 UN · R$ 120,00');
  }, 30_000);

  it('sem compras e sem contas_receber.ver: os traços e sem o em aberto', async () => {
    api(['pessoas.ver'], RESUMO, {
      ...TOTAIS,
      totalComprado: '0.00',
      quantidadeCompras: 0,
      ticketMedio: '0.00',
      primeiraCompra: null,
      ultimaCompra: null,
      produtoMaisComprado: null,
      totalEmAberto: null,
      maiorAtrasoDias: null,
    });
    renderizarComSessao(<TotaisDaPessoa pessoaId={PESSOA} />);
    const t = await screen.findByTestId('totais-pessoa');
    expect(t).toHaveTextContent('Primeira compra—');
    expect(t).not.toHaveTextContent('Total em aberto');
    expect(t).not.toHaveTextContent('Maior atraso');
  }, 30_000);
});
