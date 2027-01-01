/**
 * Financeiro › Contas correntes (ERP 14.7; F4-B5; README do ERP › decisão 139): a listagem com Banco, Saldo atual,
 * Tipo e Loja (a sem loja como "Todas (sem loja)"); o cadastro do "Banco X – conta movimento" (o caixa sem banco); a
 * inativação com saldo que pergunta e reenvia com a confirmação; a conta do sistema com o tipo, a loja e a situação
 * travados e sem Excluir; o Excluir só na conta sem movimento e com `contas_correntes.excluir`; a aba Extrato (na
 * rota) com o saldo anterior (antes do início), as colunas Entrada e Saída sem sinal, a linha anterior à data do saldo
 * marcada, o link da transferência para o extrato da outra conta (a outra conta sem acesso, sem link) e os totais (sem
 * "-0,00" no mês sem saída); o lançamento manual (os planos pela natureza e pela loja da conta) e a transferência; sem
 * `contas_correntes.lancar`, sem os botões.
 */
import type {
  ContaCorrenteDetalhe,
  ContaCorrenteResumo,
  ExtratoContaCorrente,
  LinhaExtratoContaCorrente,
  OpcoesContaCorrente,
} from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { FormularioContaCorrente, ListaContasCorrentes } from './ContasCorrentes';

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-${n.toString().padStart(12, '0')}`;
const LOJA_1 = '01928f3a-0000-7000-8000-0000000000b1';
const LOJA_2 = '01928f3a-0000-7000-8000-0000000000b2';
const LOJAS = [{ id: LOJA_1, codigo: 1, nome: 'Loja Centro', ativa: true }];
const TODAS = [
  'contas_correntes.ver',
  'contas_correntes.criar',
  'contas_correntes.editar',
  'contas_correntes.excluir',
  'contas_correntes.lancar',
];

const BANCO = id(1);
const COFRE = id(2);
const CAIXA_LOJA = id(3);

const detalhe = (extra: Partial<ContaCorrenteDetalhe> = {}): ContaCorrenteDetalhe => ({
  id: BANCO,
  descricao: 'Banco X – conta movimento',
  tipo: 'conta_corrente',
  bancoCodigo: '341',
  bancoNome: 'Itaú',
  agencia: '1234',
  agenciaDigito: null,
  conta: '56789',
  contaDigito: '0',
  carteira: null,
  convenioBoleto: null,
  chavePix: null,
  saldoInicial: '1000.00',
  dataSaldo: '2026-12-01',
  saldoAtual: '1260.10',
  lojaId: null,
  lojaNome: null,
  ativa: true,
  chaveSistema: null,
  comMovimento: true,
  versao: 3,
  criadoEm: '2026-12-01T12:00:00.000Z',
  atualizadoEm: '2026-12-20T12:00:00.000Z',
  atualizadoPorNome: 'MARIA SILVA',
  ...extra,
});

const OPCOES: OpcoesContaCorrente = {
  bancos: [
    { codigo: '001', nome: 'Banco do Brasil S.A.', nomeCurto: 'Banco do Brasil', destaque: 1 },
    { codigo: '341', nome: 'Itaú Unibanco S.A.', nomeCurto: 'Itaú', destaque: 4 },
  ],
  contas: [
    { id: BANCO, descricao: 'Banco X – conta movimento', lojaId: null, tipo: 'conta_corrente' },
    { id: COFRE, descricao: 'Cofre – Loja Centro', lojaId: LOJA_1, tipo: 'caixa' },
  ],
  planos: [
    { id: id(10), codigo: '1.02.001', nome: 'Rendimentos', tipo: 'receita', lojaIds: [] },
    { id: id(11), codigo: '2.04.001', nome: 'Tarifas bancárias', tipo: 'despesa', lojaIds: [] },
    { id: id(12), codigo: '3.01', nome: 'Repasses', tipo: 'passivo', lojaIds: [] },
    // Restritos: um só da Loja Centro e um só da Loja 2.
    { id: id(13), codigo: '2.01.001', nome: 'Aluguel Loja Centro', tipo: 'despesa', lojaIds: [LOJA_1] },
    { id: id(14), codigo: '2.01.002', nome: 'Aluguel Loja 2', tipo: 'despesa', lojaIds: [LOJA_2] },
  ],
};

const EXTRATO: ExtratoContaCorrente = {
  contaCorrenteId: BANCO,
  inicio: '2026-12-01',
  fim: '2026-12-31',
  saldoInicial: '1000.00',
  dataSaldo: '2026-12-01',
  saldoAnterior: '1000.00',
  totalEntradas: '300.00',
  totalSaidas: '49.90',
  saldoFinal: '1250.10',
  saldoAtual: '1250.10',
  linhas: [
    {
      id: id(20),
      data: '2026-11-28',
      descricao: 'Movimento antigo',
      natureza: 'saida',
      valor: '-5.00',
      origem: 'manual',
      origemId: null,
      planoContasId: id(11),
      planoContasCodigo: '2.04.001',
      planoContasNome: 'Tarifas bancárias',
      foraDoSaldo: true,
      saldo: null,
      contaParId: null,
      contaParDescricao: null,
      contaFinanceiraId: null,
      contaFinanceiraTipo: null,
      sessaoCaixaId: null,
      usuarioNome: 'MARIA SILVA',
    },
    {
      id: id(21),
      data: '2026-12-29',
      descricao: 'Tarifa do mês',
      natureza: 'saida',
      valor: '-39.90',
      origem: 'manual',
      origemId: null,
      planoContasId: id(11),
      planoContasCodigo: '2.04.001',
      planoContasNome: 'Tarifas bancárias',
      foraDoSaldo: false,
      saldo: '960.10',
      contaParId: null,
      contaParDescricao: null,
      contaFinanceiraId: null,
      contaFinanceiraTipo: null,
      sessaoCaixaId: null,
      usuarioNome: 'MARIA SILVA',
    },
    {
      id: id(22),
      data: '2026-12-30',
      descricao: 'Depósito do cofre',
      natureza: 'entrada',
      valor: '300.00',
      origem: 'transferencia',
      origemId: null,
      planoContasId: null,
      planoContasCodigo: null,
      planoContasNome: null,
      foraDoSaldo: false,
      saldo: '1260.10',
      contaParId: COFRE,
      contaParDescricao: 'Cofre – Loja Centro',
      contaFinanceiraId: null,
      contaFinanceiraTipo: null,
      sessaoCaixaId: null,
      usuarioNome: 'MARIA SILVA',
    },
    {
      id: id(23),
      data: '2026-12-31',
      descricao: 'Repasse para a outra loja',
      natureza: 'saida',
      valor: '-10.00',
      origem: 'transferencia',
      origemId: null,
      planoContasId: null,
      planoContasCodigo: null,
      planoContasNome: null,
      foraDoSaldo: false,
      saldo: '1250.10',
      // A outra conta que o usuário não vê: sem o id, com a descrição genérica da API.
      contaParId: null,
      contaParDescricao: 'outra conta corrente',
      contaFinanceiraId: null,
      contaFinanceiraTipo: null,
      sessaoCaixaId: null,
      usuarioNome: 'MARIA SILVA',
    },
  ],
};

type Pedido = { url: URL; metodo: string; corpo: unknown };

function montar(
  url: string,
  {
    permissoes = TODAS,
    conta = detalhe(),
    extrato = EXTRATO,
    extras = [] as Array<(p: Pedido) => { status?: number; corpo?: unknown } | undefined>,
  } = {},
) {
  const api = simularApi(
    ...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: true }),
    ...extras,
    ({ url: u }) => (u.pathname === '/api/contas-correntes/opcoes' ? { corpo: OPCOES } : undefined),
    ({ url: u, metodo }) =>
      metodo === 'GET' && u.pathname === `/api/contas-correntes/${conta.id}/extrato`
        ? { corpo: extrato }
        : undefined,
    ({ url: u, metodo }) =>
      metodo === 'GET' && u.pathname === `/api/contas-correntes/${conta.id}` ? { corpo: conta } : undefined,
    ({ url: u, metodo, corpo }) =>
      metodo === 'POST' && u.pathname === '/api/contas-correntes'
        ? {
            status: 201,
            corpo: detalhe({ ...(corpo as Partial<ContaCorrenteDetalhe>), id: id(9), versao: 1 }),
          }
        : undefined,
    ({ url: u, metodo }) =>
      metodo === 'POST' && u.pathname.endsWith('/lancamentos')
        ? { status: 201, corpo: { movimentoIds: [id(30)], saldoAtual: '1250.10' } }
        : undefined,
    ({ url: u, metodo }) =>
      metodo === 'POST' && u.pathname === '/api/contas-correntes/transferencias'
        ? { status: 201, corpo: { movimentoIds: [id(31), id(32)], saldoAtual: '1160.10' } }
        : undefined,
  );
  renderizarComSessao(
    <FormularioContaCorrente />,
    url,
    url.endsWith('/novo') ? '/financeiro/contas-correntes/novo' : '/financeiro/contas-correntes/:id/:aba?',
  );
  return api;
}

describe('<ListaContasCorrentes> (ERP 14.7)', () => {
  it('Descrição, Banco, Saldo atual, Tipo e Loja; a sem loja aparece como "Todas (sem loja)"', async () => {
    const itens: ContaCorrenteResumo[] = [
      {
        id: BANCO,
        descricao: 'Banco X – conta movimento',
        tipo: 'conta_corrente',
        bancoCodigo: '341',
        bancoNome: 'Itaú',
        saldoAtual: '1260.10',
        lojaId: null,
        lojaNome: null,
        ativa: true,
        chaveSistema: null,
        versao: 1,
      },
      {
        id: COFRE,
        descricao: 'Cofre – Loja Centro',
        tipo: 'caixa',
        bancoCodigo: null,
        bancoNome: null,
        saldoAtual: '-20.00',
        lojaId: LOJA_1,
        lojaNome: 'Loja Centro',
        ativa: true,
        chaveSistema: null,
        versao: 1,
      },
    ];
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: TODAS, lojas: LOJAS, todasLojas: true }),
      ({ url }) =>
        url.pathname === '/api/contas-correntes'
          ? { corpo: { itens, total: 2, pagina: 1, tamanho: 50 } }
          : undefined,
    );
    renderizarComSessao(<ListaContasCorrentes />, '/financeiro/contas-correntes');
    const tabela = await screen.findByRole('table');
    const banco = (await within(tabela).findByRole('link', { name: 'Banco X – conta movimento' })).closest(
      'tr',
    )!;
    expect(banco).toHaveTextContent('341 - Itaú');
    expect(banco).toHaveTextContent('R$ 1.260,10');
    expect(banco).toHaveTextContent('Conta corrente');
    expect(banco).toHaveTextContent('Todas (sem loja)');
    const cofre = within(tabela).getByRole('link', { name: 'Cofre – Loja Centro' }).closest('tr')!;
    expect(cofre).toHaveTextContent('Caixa / cofre');
    expect(cofre).toHaveTextContent('Loja Centro');
    expect(within(cofre).getByText(/-R\$\s?20,00|R\$\s?-20,00/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Nova conta/ })).toHaveAttribute(
      'href',
      '/financeiro/contas-correntes/novo',
    );
    const pedido = chamadas.find((c) => c.url.pathname === '/api/contas-correntes')!;
    expect(pedido.url.searchParams.get('situacao')).toBe('ativos');
  });
});

describe('<FormularioContaCorrente> – aba Dados (ERP 14.7)', () => {
  it('pronto: cadastra o "Banco X – conta movimento" com o banco da lista', async () => {
    const u = userEvent.setup();
    const { chamadas } = montar('/financeiro/contas-correntes/novo');
    await u.type(await screen.findByRole('textbox', { name: /^Descrição/ }), 'Banco X – conta movimento');
    const banco = screen.getByRole('combobox', { name: /^Banco/ });
    await u.click(banco);
    await u.click(await screen.findByRole('option', { name: '341 - Itaú', hidden: true }));
    await u.type(screen.getByRole('textbox', { name: /^Agência/ }), '1234');
    const saldo = screen.getByRole('textbox', { name: /^Saldo inicial/ });
    await u.clear(saldo);
    await u.type(saldo, '1.000,50');
    await u.click(screen.getByRole('button', { name: /Salvar/ }));
    const post = () =>
      chamadas.find((c) => c.metodo === 'POST' && c.url.pathname === '/api/contas-correntes');
    await waitFor(() => expect(post()).toBeDefined());
    expect(post()!.corpo).toMatchObject({
      descricao: 'Banco X – conta movimento',
      tipo: 'conta_corrente',
      bancoCodigo: '341',
      agencia: '1234',
      saldoInicial: '1000.50',
      lojaId: null,
      ativa: true,
    });
  }, 30_000);

  it('o caixa não pede banco e não manda o banco que tinha ficado escolhido', async () => {
    const u = userEvent.setup();
    const { chamadas } = montar('/financeiro/contas-correntes/novo');
    await u.type(await screen.findByRole('textbox', { name: /^Descrição/ }), 'Cofre – Loja Centro');
    await u.click(screen.getByRole('combobox', { name: /^Banco/ }));
    await u.click(await screen.findByRole('option', { name: '001 - Banco do Brasil', hidden: true }));
    await u.click(screen.getByRole('combobox', { name: /^Tipo/ }));
    await u.click(await screen.findByRole('option', { name: 'Caixa / cofre', hidden: true }));
    expect(screen.queryByRole('combobox', { name: /^Banco/ })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /Salvar/ }));
    const post = () =>
      chamadas.find((c) => c.metodo === 'POST' && c.url.pathname === '/api/contas-correntes');
    await waitFor(() => expect(post()).toBeDefined());
    expect(post()!.corpo).toMatchObject({ tipo: 'caixa', bancoCodigo: null });
  }, 30_000);

  it('inativar com saldo: a API pede a confirmação, a tela pergunta e reenvia com confirmarInativacao', async () => {
    const u = userEvent.setup();
    const { chamadas } = montar(`/financeiro/contas-correntes/${BANCO}`, {
      extras: [
        ({ url, metodo, corpo }) =>
          metodo === 'PUT' && url.pathname === `/api/contas-correntes/${BANCO}`
            ? (corpo as { confirmarInativacao: boolean }).confirmarInativacao
              ? { corpo: detalhe({ ativa: false, versao: 4 }) }
              : {
                  status: 422,
                  corpo: {
                    codigo: 'REGRA_NEGOCIO',
                    mensagem: 'A conta tem saldo de R$ 1.260,10: confirme para inativar.',
                    detalhes: { codigo: 'CONFIRMAR_INATIVACAO', saldo: '1260.10' },
                  },
                }
            : undefined,
      ],
    });
    await u.click(await screen.findByRole('switch', { name: 'Ativa' }));
    await u.click(screen.getByRole('button', { name: /Salvar/ }));
    const modal = await screen.findByRole('dialog', { name: 'Inativar conta com saldo' });
    expect(modal).toHaveTextContent('A conta tem saldo de R$ 1.260,10');
    // O pedido de confirmação não aparece como erro no formulário.
    expect(screen.queryByText('Não foi possível salvar')).not.toBeInTheDocument();
    await u.click(within(modal).getByRole('button', { name: 'Inativar mesmo assim' }));
    const puts = () => chamadas.filter((c) => c.metodo === 'PUT');
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[0]!.corpo).toMatchObject({ ativa: false, confirmarInativacao: false });
    expect(puts()[1]!.corpo).toMatchObject({ ativa: false, confirmarInativacao: true, versao: 3 });
  }, 30_000);

  it('a conta do sistema: o tipo, a loja e a situação travados, e sem Excluir', async () => {
    montar(`/financeiro/contas-correntes/${CAIXA_LOJA}`, {
      conta: detalhe({
        id: CAIXA_LOJA,
        descricao: 'Caixa – Loja Centro',
        tipo: 'caixa',
        bancoCodigo: null,
        bancoNome: null,
        lojaId: LOJA_1,
        lojaNome: 'Loja Centro',
        chaveSistema: `caixa_loja:${LOJA_1}`,
        comMovimento: false,
      }),
    });
    expect(await screen.findByText(/Conta do sistema/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /^Tipo/ })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: /^Loja/ })).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Ativa' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Excluir' })).not.toBeInTheDocument();
  });

  it('a conta com movimento não oferece Excluir', async () => {
    montar(`/financeiro/contas-correntes/${BANCO}`);
    expect(
      await screen.findByText('A conta tem movimentos: não se exclui, só se inativa.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Excluir' })).not.toBeInTheDocument();
  });

  it('a sem movimento oferece Excluir', async () => {
    montar(`/financeiro/contas-correntes/${BANCO}`, { conta: detalhe({ comMovimento: false }) });
    expect(await screen.findByRole('button', { name: 'Excluir' })).toBeInTheDocument();
    expect(screen.queryByText(/A conta tem movimentos/)).not.toBeInTheDocument();
  });

  it('a sem movimento, sem contas_correntes.excluir, não oferece Excluir', async () => {
    montar(`/financeiro/contas-correntes/${BANCO}`, {
      conta: detalhe({ comMovimento: false }),
      permissoes: TODAS.filter((p) => p !== 'contas_correntes.excluir'),
    });
    expect(await screen.findByRole('textbox', { name: /^Descrição/ })).toHaveValue(
      'Banco X – conta movimento',
    );
    expect(screen.queryByRole('button', { name: 'Excluir' })).not.toBeInTheDocument();
  });
});

describe('<FormularioContaCorrente> – aba Extrato (ERP 14.7)', () => {
  it('o saldo anterior, Entrada e Saída sem sinal, a linha anterior à data do saldo marcada, o link da transferência e os totais', async () => {
    const { chamadas } = montar(`/financeiro/contas-correntes/${BANCO}/extrato`);
    const tarifa = (await screen.findByText('Tarifa do mês')).closest('tr')!;
    // As colunas da ERP 14.7, na ordem.
    expect(screen.getAllByRole('columnheader').map((c) => c.textContent)).toEqual([
      'Data',
      'Descrição',
      'Documento/origem',
      'Plano de contas',
      'Entrada',
      'Saída',
      'Saldo',
    ]);
    const celulas = (tr: HTMLElement) =>
      within(tr)
        .getAllByRole('cell')
        .map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim());
    expect(celulas(tarifa)).toEqual([
      '29/12/2026',
      'Tarifa do mêsMARIA SILVA',
      'Lançamento manual',
      '2.04.001 Tarifas bancárias',
      '',
      'R$ 39,90',
      'R$ 960,10',
    ]);
    const deposito = screen.getByText('Depósito do cofre').closest('tr')!;
    expect(celulas(deposito).slice(4)).toEqual(['R$ 300,00', '', 'R$ 1.260,10']);
    const antigo = screen.getByText('Movimento antigo').closest('tr')!;
    expect(antigo).toHaveTextContent('Antes da data do saldo');
    expect(antigo).toHaveTextContent('—');
    expect(screen.getByRole('link', { name: 'Transferência: Cofre – Loja Centro' })).toHaveAttribute(
      'href',
      `/financeiro/contas-correntes/${COFRE}/extrato`,
    );
    // A outra conta que o usuário não vê: a descrição genérica, sem link.
    const semAcesso = screen.getByText('Repasse para a outra loja').closest('tr')!;
    expect(semAcesso).toHaveTextContent('Transferência: outra conta corrente');
    expect(within(semAcesso).queryByRole('link')).not.toBeInTheDocument();
    // "Antes de": o saldo anterior não tem os movimentos do próprio dia do início.
    expect(screen.getByText(/Saldo anterior \(antes de 01\/12\/2026\)/)).toHaveTextContent('R$ 1.000,00');
    expect(screen.getByText(/^Saídas/)).toHaveTextContent(/^Saídas: R\$ 49,90$/);
    expect(screen.getByText(/Saldo final/)).toHaveTextContent('R$ 1.250,10');
    const pedido = chamadas.find((c) => c.url.pathname.endsWith('/extrato'))!;
    expect(pedido.url.searchParams.get('inicio')).toMatch(/^\d{4}-\d{2}-01$/);
  });

  it('a sangria e a baixa da conta da sessão levam ao fechamento do caixa, com o cofre ao lado (F4-B17)', async () => {
    const SESSAO = id(90);
    const linha = (
      n: number,
      descricao: string,
      origem: LinhaExtratoContaCorrente['origem'],
      par: string | null,
    ): LinhaExtratoContaCorrente => ({
      ...EXTRATO.linhas[1]!,
      id: id(n),
      descricao,
      origem,
      planoContasId: null,
      planoContasCodigo: null,
      planoContasNome: null,
      contaParId: par ? COFRE : null,
      contaParDescricao: par,
      sessaoCaixaId: SESSAO,
    });
    montar(`/financeiro/contas-correntes/${BANCO}/extrato`, {
      extrato: {
        ...EXTRATO,
        linhas: [
          linha(30, 'Sangria do caixa 01', 'sangria', 'Cofre – Loja Centro'),
          linha(31, 'Vendas em dinheiro do caixa 01', 'baixa', null),
        ],
      },
    });
    const sangria = (await screen.findByText('Sangria do caixa 01')).closest('tr')!;
    expect(within(sangria).getByRole('link')).toHaveAttribute(
      'href',
      `/financeiro/fechamentos-caixa/${SESSAO}`,
    );
    expect(within(sangria).getByRole('link')).toHaveTextContent(/: Cofre – Loja Centro$/);
    const baixa = screen.getByText('Vendas em dinheiro do caixa 01').closest('tr')!;
    expect(within(baixa).getByRole('link')).toHaveAttribute(
      'href',
      `/financeiro/fechamentos-caixa/${SESSAO}`,
    );
  });

  it('o período sem saída mostra "Saídas: R$ 0,00", sem o sinal', async () => {
    montar(`/financeiro/contas-correntes/${BANCO}/extrato`, {
      extrato: { ...EXTRATO, totalSaidas: '0.00', linhas: [] },
    });
    expect(await screen.findByText('Nenhum movimento no período.')).toBeInTheDocument();
    expect(screen.getByText(/^Saídas/)).toHaveTextContent(/^Saídas: R\$ 0,00$/);
  });

  it('o lançamento manual: os planos pela natureza; grava e fecha', async () => {
    const u = userEvent.setup();
    const { chamadas } = montar(`/financeiro/contas-correntes/${BANCO}/extrato`);
    await u.click(await screen.findByRole('button', { name: 'Lançamento manual' }));
    const modal = await screen.findByRole('dialog', { name: /Lançamento manual/ });
    await u.type(within(modal).getByRole('textbox', { name: /^Valor/ }), '39,90');
    await u.type(within(modal).getByRole('textbox', { name: /^Descrição/ }), 'Tarifa do mês');
    await u.click(within(modal).getByRole('combobox', { name: /^Plano de contas/ }));
    // Débito: a despesa e o passivo, não a receita.
    expect(
      await screen.findByRole('option', { name: '2.04.001 Tarifas bancárias', hidden: true }),
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '3.01 Repasses', hidden: true })).toBeInTheDocument();
    expect(
      screen.queryByRole('option', { name: '1.02.001 Rendimentos', hidden: true }),
    ).not.toBeInTheDocument();
    // A conta sem loja: só os planos que valem em todas as lojas.
    expect(
      screen.queryByRole('option', { name: '2.01.001 Aluguel Loja Centro', hidden: true }),
    ).not.toBeInTheDocument();
    await u.click(screen.getByRole('option', { name: '2.04.001 Tarifas bancárias', hidden: true }));
    await u.click(within(modal).getByRole('button', { name: 'Lançar' }));
    const post = () => chamadas.find((c) => c.metodo === 'POST' && c.url.pathname.endsWith('/lancamentos'));
    await waitFor(() => expect(post()).toBeDefined());
    expect(post()!.url.pathname).toBe(`/api/contas-correntes/${BANCO}/lancamentos`);
    expect(post()!.corpo).toMatchObject({
      natureza: 'saida',
      valor: '39.90',
      descricao: 'Tarifa do mês',
      planoContasId: id(11),
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /Lançamento manual/ })).not.toBeInTheDocument(),
    );
  }, 30_000);

  it('o lançamento na conta de uma loja: os planos sem restrição e os dessa loja, não os de outra', async () => {
    const u = userEvent.setup();
    montar(`/financeiro/contas-correntes/${COFRE}/extrato`, {
      conta: detalhe({
        id: COFRE,
        descricao: 'Cofre – Loja Centro',
        tipo: 'caixa',
        bancoCodigo: null,
        bancoNome: null,
        lojaId: LOJA_1,
        lojaNome: 'Loja Centro',
      }),
    });
    await u.click(await screen.findByRole('button', { name: 'Lançamento manual' }));
    const modal = await screen.findByRole('dialog', { name: /Lançamento manual/ });
    await u.click(within(modal).getByRole('combobox', { name: /^Plano de contas/ }));
    expect(
      await screen.findByRole('option', { name: '2.01.001 Aluguel Loja Centro', hidden: true }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: '2.04.001 Tarifas bancárias', hidden: true }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('option', { name: '2.01.002 Aluguel Loja 2', hidden: true }),
    ).not.toBeInTheDocument();
  }, 30_000);

  it('a transferência: o destino entre as outras contas; grava', async () => {
    const u = userEvent.setup();
    const { chamadas } = montar(`/financeiro/contas-correntes/${BANCO}/extrato`);
    await u.click(await screen.findByRole('button', { name: 'Transferência' }));
    const modal = await screen.findByRole('dialog', { name: /Transferência de/ });
    await u.click(within(modal).getByRole('combobox', { name: /^Para a conta/ }));
    expect(
      screen.queryByRole('option', { name: 'Banco X – conta movimento', hidden: true }),
    ).not.toBeInTheDocument();
    await u.click(await screen.findByRole('option', { name: 'Cofre – Loja Centro', hidden: true }));
    await u.type(within(modal).getByRole('textbox', { name: /^Valor/ }), '100');
    await u.type(within(modal).getByRole('textbox', { name: /^Descrição/ }), 'Troco para o cofre');
    await u.click(within(modal).getByRole('button', { name: 'Transferir' }));
    const post = () =>
      chamadas.find((c) => c.metodo === 'POST' && c.url.pathname === '/api/contas-correntes/transferencias');
    await waitFor(() => expect(post()).toBeDefined());
    expect(post()!.corpo).toMatchObject({
      origemContaId: BANCO,
      destinoContaId: COFRE,
      valor: '100.00',
      descricao: 'Troco para o cofre',
    });
  }, 30_000);

  it('sem contas_correntes.lancar, o extrato aparece sem os botões', async () => {
    montar(`/financeiro/contas-correntes/${BANCO}/extrato`, { permissoes: ['contas_correntes.ver'] });
    expect(await screen.findByText('Tarifa do mês')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Lançamento manual' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Transferência' })).not.toBeInTheDocument();
  });
});
