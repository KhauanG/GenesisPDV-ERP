import type {
  PaginaVendas,
  PreviaCancelamentoVenda,
  PreviaDevolucaoVenda,
  RespostaDevolverVenda,
  RespostaCancelarVenda,
  SessaoCaixaDetalhe,
  VendaDetalhe,
} from '@genesis/shared';
import { ALERTA_FINANCEIRO_PENDENTE, ALERTA_LIMITE_CREDITO_EXCEDIDO } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { Dashboard, intervaloDoMes } from '../Dashboard';
import { diaOperacionalHoje } from './comum';
import { DetalheFechamentoCaixa } from './FechamentosCaixa';
import { DetalheVenda, ListaVendas } from './Vendas';

afterEach(() => vi.unstubAllGlobals());

const CENTRO = '01928f3a-0000-7000-8000-0000000000a1';
const TREINO = '01928f3a-0000-7000-8000-0000000000a9';
const SESSAO = '01928f3a-0000-7000-8000-0000000000c1';
const VENDA = '01928f3a-0000-7000-8000-0000000000d1';
const LOJAS = [
  { id: CENTRO, codigo: 1, nome: 'Loja 1 - Centro', ativa: true, treino: false },
  { id: TREINO, codigo: 9, nome: 'Loja Treino', ativa: true, treino: true },
];

const PAGINA: PaginaVendas = {
  itens: [
    {
      id: VENDA,
      numero: 2,
      numeroExibicao: 'L01-C01-000002',
      clienteId: null,
      clienteNome: null,
      diaOperacional: '2026-10-29',
      iniciadaEm: '2026-10-29T19:55:00.000Z',
      finalizadaEm: '2026-10-29T20:00:00.000Z',
      tipo: 'pdv',
      canal: 'pdv',
      status: 'cancelada',
      devolucao: 'nenhuma',
      statusFiscal: 'nao_aplicavel',
      subtotalBruto: '80.00',
      descontos: '0.00',
      total: '80.00',
      lojaId: CENTRO,
      lojaCodigo: 1,
      lojaNome: 'Loja 1 - Centro',
      lojaTreino: false,
      numeroCaixa: 1,
      operadorNome: 'MARIA',
      vendedorNome: 'JOAO VENDEDOR',
      baixaInterna: false,
    },
  ],
  total: 1,
  pagina: 1,
  tamanho: 20,
  totais: {
    quantidade: 1,
    canceladas: 1,
    totalBruto: '0.00',
    descontos: '0.00',
    totalLiquido: '0.00',
    baixasInternas: 0,
  },
};

describe('diaOperacionalHoje (D7)', () => {
  it('antes das 05:00 de Brasília ainda é o dia anterior', () => {
    expect(diaOperacionalHoje(new Date('2026-11-03T06:59:00Z'))).toBe('2026-11-02');
    expect(diaOperacionalHoje(new Date('2026-11-03T08:00:00Z'))).toBe('2026-11-03');
  });
  it('intervaloDoMes', () => {
    expect(intervaloDoMes('2026-02')).toEqual({ dataInicial: '2026-02-01', dataFinal: '2026-02-28' });
  });
});

describe('<ListaVendas> (ERP 15.4.1, C12)', () => {
  it('padrão: dia operacional de hoje e sem a loja de treino; a sessão vinda do link vai à API', async () => {
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver'], lojas: LOJAS, todasLojas: true }),
      ({ url }) => (url.pathname === '/api/vendas' ? { corpo: PAGINA } : undefined),
    );
    renderizarComSessao(<ListaVendas />, `/vendas?sessaoCaixaId=${SESSAO}&dataInicial=&dataFinal=`);
    expect(await screen.findByText('L01-C01-000002')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Cancelada')).toBeInTheDocument();
    expect(screen.getByTestId('totais-vendas')).toHaveTextContent('1 cancelada(s), fora dos valores');
    expect(screen.getByRole('combobox', { name: 'Loja de treino' })).toHaveValue('Sem a loja de treino');
    const busca = chamadas.find((c) => c.url.pathname === '/api/vendas')!;
    expect(busca.url.searchParams.get('sessaoCaixaId')).toBe(SESSAO);
    expect(busca.url.searchParams.get('treino')).toBe('excluir');
    expect(busca.url.searchParams.has('dataInicial')).toBe(false);
    // Sem `usuarios.ver` e `formas_pagamento.ver` os filtros de operador e de forma não aparecem.
    expect(screen.queryByRole('combobox', { name: 'Operador PDV' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Vendedor' })).not.toBeInTheDocument();
  }, 30_000);

  it('a coluna Vendedor e o filtro Vendedor (com usuarios.ver) mandam vendedorId à API (F3-B28; PDV 15)', async () => {
    const u = userEvent.setup();
    const JOAO = '01928f3a-0000-7000-8000-0000000000e1';
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'usuarios.ver'], lojas: [LOJAS[0]!], todasLojas: true }),
      ({ url }) =>
        url.pathname === '/api/usuarios'
          ? {
              corpo: {
                itens: [
                  {
                    id: JOAO,
                    codigo: 12,
                    nome: 'JOAO VENDEDOR',
                    login: 'joao',
                    perfilId: null,
                    perfilNome: null,
                    master: false,
                    ativo: true,
                    ultimoLoginEm: null,
                    versao: 1,
                  },
                ],
                total: 1,
                pagina: 1,
                tamanho: 'todos',
              },
            }
          : undefined,
      ({ url }) => (url.pathname === '/api/vendas' ? { corpo: PAGINA } : undefined),
    );
    renderizarComSessao(<ListaVendas />, '/vendas');
    const tabela = await screen.findByRole('table');
    expect(await within(tabela).findByText('JOAO VENDEDOR')).toBeInTheDocument();
    expect(within(tabela).getByRole('columnheader', { name: 'Vendedor' })).toBeInTheDocument();
    await u.click(screen.getByRole('combobox', { name: 'Vendedor' }));
    // O operador e o vendedor listam os mesmos usuários: a opção é a da lista aberta (a última montada).
    await u.click(
      (await screen.findAllByRole('option', { name: '12 - JOAO VENDEDOR', hidden: true })).at(-1)!,
    );
    await u.click(screen.getByRole('button', { name: 'Pesquisar' }));
    await waitFor(() =>
      expect(
        chamadas
          .filter((c) => c.url.pathname === '/api/vendas')
          .at(-1)!
          .url.searchParams.get('vendedorId'),
      ).toBe(JOAO),
    );
  }, 30_000);

  it('o filtro da sessão (link do fechamento) aparece como aviso e sai pelo Remover', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver'], lojas: LOJAS, todasLojas: true }),
      ({ url }) => (url.pathname === '/api/vendas' ? { corpo: PAGINA } : undefined),
    );
    renderizarComSessao(
      <ListaVendas />,
      `/vendas?sessaoCaixaId=${SESSAO}&lojaId=${CENTRO}&dataInicial=&dataFinal=`,
    );
    const aviso = await screen.findByTestId('filtro-oculto-sessaoCaixaId');
    expect(aviso).toHaveTextContent('Mostrando só as vendas de uma sessão de caixa');
    // Trocar as datas e pesquisar mantém a sessão (o aviso continua dizendo por quê).
    await u.type(screen.getByLabelText('Data inicial (dia operacional)'), '29/10/2026');
    await u.click(screen.getByRole('button', { name: 'Pesquisar' }));
    expect(screen.getByTestId('filtro-oculto-sessaoCaixaId')).toBeInTheDocument();
    await u.click(within(aviso).getByRole('button', { name: 'Remover o filtro Sessão de caixa' }));
    await waitFor(() => expect(screen.queryByTestId('filtro-oculto-sessaoCaixaId')).not.toBeInTheDocument());
    const ultima = chamadas.filter((c) => c.url.pathname === '/api/vendas').at(-1)!;
    expect(ultima.url.searchParams.has('sessaoCaixaId')).toBe(false);
    expect(ultima.url.searchParams.get('lojaId')).toBe(CENTRO);
  }, 30_000);

  it('o filtro "Peso digitado" manda pesoDigitado=true à API (F3-B21; PDV 10.7)', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver'], lojas: [LOJAS[0]!], todasLojas: true }),
      ({ url }) => (url.pathname === '/api/vendas' ? { corpo: PAGINA } : undefined),
    );
    renderizarComSessao(<ListaVendas />, '/vendas');
    await screen.findByText('L01-C01-000002');
    expect(chamadas.find((c) => c.url.pathname === '/api/vendas')!.url.searchParams.has('pesoDigitado')).toBe(
      false,
    );
    await u.click(screen.getByRole('combobox', { name: 'Peso digitado' }));
    await u.click(await screen.findByRole('option', { name: 'Só com peso digitado', hidden: true }));
    await u.click(screen.getByRole('button', { name: 'Pesquisar' }));
    await waitFor(() =>
      expect(
        chamadas
          .filter((c) => c.url.pathname === '/api/vendas')
          .at(-1)!
          .url.searchParams.get('pesoDigitado'),
      ).toBe('true'),
    );
  }, 30_000);

  it('a baixa interna na lista: a marca, fora dos totais (contada à parte), e o filtro "Baixa interna" (F3-B52b)', async () => {
    const u = userEvent.setup();
    const baixa = {
      ...PAGINA.itens[0]!,
      id: 'b1',
      numeroExibicao: 'L01-C01-000003',
      status: 'finalizada',
      baixaInterna: true,
    };
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver'], lojas: [LOJAS[0]!], todasLojas: true }),
      ({ url }) =>
        url.pathname === '/api/vendas'
          ? {
              corpo: {
                ...PAGINA,
                itens: [...PAGINA.itens, baixa],
                total: 2,
                totais: { ...PAGINA.totais, baixasInternas: 1 },
              } satisfies PaginaVendas,
            }
          : undefined,
    );
    renderizarComSessao(<ListaVendas />, '/vendas');
    const linha = (await screen.findByText('L01-C01-000003')).closest('tr')!;
    expect(within(linha).getByTestId('badge-baixa-interna')).toHaveTextContent('Baixa interna');
    expect(
      within(screen.getByText('L01-C01-000002').closest('tr')!).queryByTestId('badge-baixa-interna'),
    ).toBeNull();
    expect(screen.getByTestId('totais-baixas-internas')).toHaveTextContent(
      'Baixas internas: 1 (fora dos totais)',
    );
    expect(screen.getByRole('combobox', { name: 'Baixa interna' })).toHaveValue('Todas');
    await u.click(screen.getByRole('combobox', { name: 'Baixa interna' }));
    await u.click(await screen.findByRole('option', { name: 'Sem as baixas internas', hidden: true }));
    await u.click(screen.getByRole('button', { name: 'Pesquisar' }));
    await waitFor(() =>
      expect(
        chamadas
          .filter((c) => c.url.pathname === '/api/vendas')
          .at(-1)!
          .url.searchParams.get('baixaInterna'),
      ).toBe('sem'),
    );
  }, 30_000);

  it('o rascunho (F3-B56; D249) mostra a data da criação no lugar da finalização e do dia operacional', async () => {
    const rascunho = {
      ...PAGINA.itens[0]!,
      id: 'r1',
      numeroExibicao: 'L01-C00-000007',
      canal: 'erp',
      tipo: 'venda',
      status: 'rascunho',
      numeroCaixa: 0,
      diaOperacional: null,
      finalizadaEm: null,
      iniciadaEm: '2026-12-26T13:30:00.000Z',
    } satisfies PaginaVendas['itens'][number];
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver'], lojas: [LOJAS[0]!], todasLojas: true }),
      ({ url }) =>
        url.pathname === '/api/vendas'
          ? { corpo: { ...PAGINA, itens: [...PAGINA.itens, rascunho], total: 2 } satisfies PaginaVendas }
          : undefined,
    );
    renderizarComSessao(<ListaVendas />, '/vendas');
    const linha = (await screen.findByText('L01-C00-000007')).closest('tr')!;
    expect(linha).toHaveTextContent('26/12/2026');
    expect(linha).toHaveTextContent('Criado (rascunho)');
    expect(linha).not.toHaveTextContent('Dia');
    // A venda finalizada continua com a finalização e o dia operacional.
    expect(screen.getByText('L01-C01-000002').closest('tr')!).toHaveTextContent('Dia 29/10/2026');
  }, 30_000);

  it('sem a sessão no link, as datas padrão são o dia operacional de hoje', async () => {
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver'], lojas: [LOJAS[0]!], todasLojas: true }),
      ({ url }) => (url.pathname === '/api/vendas' ? { corpo: { ...PAGINA, itens: [] } } : undefined),
    );
    renderizarComSessao(<ListaVendas />, '/vendas');
    await waitFor(() => expect(chamadas.some((c) => c.url.pathname === '/api/vendas')).toBe(true));
    const busca = chamadas.find((c) => c.url.pathname === '/api/vendas')!;
    expect(busca.url.searchParams.get('dataInicial')).toBe(diaOperacionalHoje());
    expect(busca.url.searchParams.get('dataFinal')).toBe(diaOperacionalHoje());
    // Sem loja de treino na empresa, sem o filtro; sem a sessão no link, sem o aviso dela.
    expect(screen.queryByRole('combobox', { name: 'Loja de treino' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('filtro-oculto-sessaoCaixaId')).not.toBeInTheDocument();
  }, 30_000);
});

const DETALHE: VendaDetalhe = {
  ...PAGINA.itens[0]!,
  modo: 'balcao',
  iniciadaEm: '2026-10-29T19:58:00.000Z',
  terminalId: null,
  terminalDescricao: 'PC do balcão',
  sessaoCaixaId: SESSAO,
  operadorId: 'u1',
  vendedorId: 'u2',
  cpfCnpjNota: null,
  nomeNota: null,
  tipoPreco: 'varejo',
  qtdItens: 1,
  descontoItens: '0.00',
  descontoTotal: '0.00',
  descontoTotalOrigem: null,
  acrescimoTotal: '0.00',
  troco: '0.00',
  observacao: null,
  relogioConfiavel: true,
  canceladaEm: '2026-10-29T20:10:00.000Z',
  canceladaPorNome: 'MARIA',
  cancelamentoAutorizadoPorNome: 'GERENTE',
  motivoCancelamento: 'Cliente desistiu da compra apos o pagamento',
  cancelamentoOrigem: 'pdv',
  formaDevolucaoCancelamento: null,
  itens: [
    {
      id: 'i1',
      sequencia: 1,
      produtoId: 'p1',
      produtoCodigo: 7,
      descricao: 'CERV BRAHMA LT 350ML',
      codigoLido: null,
      unidade: 'UN',
      quantidade: '16.000',
      precoTabela: '5.0000',
      precoUnitario: '5.0000',
      origemPreco: 'varejo',
      valorBruto: '80.00',
      descontoItem: '0.00',
      descontoRateado: '0.00',
      valorLiquido: '80.00',
      kitDescricao: null,
      vasilhameItemOrigemId: null,
      lote: null,
      origemEntrada: 'leitor',
      pesoDigitado: false,
      cancelado: false,
      canceladoEm: null,
      canceladoPorNome: null,
      motivoCancelamento: null,
      custoUnitario: null,
      loteId: null,
      validadeLote: null,
      variacaoId: null,
      codigoBarrasId: null,
      descontoPromocao: '0.00',
      promocaoId: null,
      acrescimoRateado: '0.00',
      freteRateado: '0.00',
      quantidadeReferenciaPreco: null,
      grupoPrecoQuantidadeId: null,
      kitGrupoId: null,
      kitProdutoId: null,
      kitQuantidade: null,
      kitPrecoUnitario: null,
      kitComponenteId: null,
      kitAlternativaId: null,
      kitAcrescimo: '0.0000',
      itemOrcamentoId: null,
      descontoItemOrcamento: null,
      complementos: [],
    },
  ],
  pagamentos: [
    {
      id: 'pg1',
      sequencia: 1,
      formaPagamentoId: 'f1',
      descricaoForma: 'Cartão de Crédito',
      tipoForma: 'cartao_credito',
      valor: '80.00',
      valorRecebido: null,
      troco: '0.00',
      parcelas: 1,
      status: 'estornado',
      bandeiraNome: 'Visa',
      nsu: '123',
      autorizacao: null,
      autorizadoPorNome: null,
      vencimentos: [],
    },
  ],
  lucro: null,
  versao: 1,
  descontoTotalPct: null,
  clienteDescontoPct: null,
  formularioRascunho: null,
  valorFrete: '0.00',
  enderecoEntregaId: null,
  enderecoEntrega: null,
  enderecoFaturamentoId: null,
  qtdParcelas: null,
  complementos: {
    dataEntrega: null,
    observacao: null,
    observacaoNfe: null,
    freteModalidade: null,
    freteTipo: null,
    transportadoraId: null,
    volumes: [],
  },
  transportadoraNome: null,
  trocas: [],
  orcamento: null,
  alertas: [],
  contas: [],
};

describe('<DetalheVenda> (ERP 15.4.2, C12)', () => {
  it('venda cancelada: aviso com o motivo, itens e, no Financeiro, pagamento estornado sem o lucro', async () => {
    const u = userEvent.setup();
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'fechamentos_caixa.ver'], lojas: LOJAS, todasLojas: true }),
      ({ url }) => (url.pathname === `/api/vendas/${VENDA}` ? { corpo: DETALHE } : undefined),
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    expect(await screen.findByRole('heading', { name: 'Venda L01-C01-000002' })).toBeInTheDocument();
    expect(screen.getByText(/Motivo: Cliente desistiu da compra apos o pagamento/)).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Itens da venda' })).toHaveTextContent(
      '7 - CERV BRAHMA LT 350ML',
    );
    expect(screen.getByText('JOAO VENDEDOR')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver fechamento' })).toHaveAttribute(
      'href',
      `/financeiro/fechamentos-caixa/${SESSAO}`,
    );
    await u.click(screen.getByRole('tab', { name: 'Financeiro' }));
    const pagamentos = await screen.findByRole('table', { name: 'Pagamentos da venda' });
    expect(within(pagamentos).getByText('estornado')).toBeInTheDocument();
    expect(within(pagamentos).getByText('Visa · NSU 123')).toBeInTheDocument();
    expect(screen.queryByText('Lucro')).not.toBeInTheDocument();
  }, 30_000);
});

describe('<DetalheVenda> com etiqueta de balança e peso digitado (F3-B21; PDV 10.6, 10.7)', () => {
  it('o item de peso digitado e o da etiqueta são marcados', async () => {
    const queijo = {
      ...DETALHE.itens[0]!,
      descricao: 'QUEIJO COALHO KG',
      unidade: 'KG',
      quantidade: '0.750',
    };
    simularApi(...rotasSessao({ permissoes: ['vendas.ver'], lojas: LOJAS, todasLojas: true }), ({ url }) =>
      url.pathname === `/api/vendas/${VENDA}`
        ? {
            corpo: {
              ...DETALHE,
              itens: [
                { ...queijo, id: 'i1', origemEntrada: 'teclado', pesoDigitado: true },
                { ...queijo, id: 'i2', sequencia: 2, origemEntrada: 'etiqueta', origemPreco: 'balanca' },
                { ...DETALHE.itens[0]!, id: 'i3', sequencia: 3 },
              ],
            } satisfies VendaDetalhe,
          }
        : undefined,
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    const itens = await screen.findByRole('table', { name: 'Itens da venda' });
    const linhas = within(itens).getAllByRole('row').slice(1);
    expect(within(linhas[0]!).getByTestId('peso-digitado')).toHaveTextContent('Peso digitado');
    expect(within(linhas[1]!).getByText('Etiqueta de balança')).toBeInTheDocument();
    expect(within(linhas[1]!).queryByTestId('peso-digitado')).not.toBeInTheDocument();
    expect(within(linhas[2]!).queryByTestId('peso-digitado')).not.toBeInTheDocument();
  }, 30_000);
});

/** A venda do caixa finalizada, de sessão fechada, para o cancelamento pelo ERP (F3-B11). */
const FINALIZADA: VendaDetalhe = {
  ...DETALHE,
  status: 'finalizada',
  canceladaEm: null,
  canceladaPorNome: null,
  cancelamentoAutorizadoPorNome: null,
  motivoCancelamento: null,
  cancelamentoOrigem: null,
  pagamentos: DETALHE.pagamentos.map((pg) => ({ ...pg, status: 'aprovado' })),
};

const PREVIA: PreviaCancelamentoVenda = {
  podeCancelar: true,
  bloqueio: null,
  exigeFormaDevolucao: true,
  baixaInterna: false,
  formasDevolucao: ['dinheiro_cofre', 'estorno_cartao', 'estorno_pix'],
  devolveVazios: true,
  cascosARecolher: 0,
  valorVoltaAoVale: '0.00',
  valorADevolver: '80.00',
  valorValeCancelado: '0.00',
  avisos: [],
  vale: null,
  contasDevolucao: [],
  contaDevolucaoPadraoId: null,
};

/** A API do detalhe com a prévia e o cancelamento; `previa` troca a prévia e o POST devolve a venda cancelada. */
function apiDoCancelamento(permissoes: string[], previa: PreviaCancelamentoVenda = PREVIA) {
  return simularApi(...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: true }), ({ url, metodo }) => {
    if (url.pathname === `/api/vendas/${VENDA}/cancelamento`) return { corpo: previa };
    if (url.pathname === `/api/vendas/${VENDA}/cancelar` && metodo === 'POST')
      return {
        corpo: {
          ...FINALIZADA,
          status: 'cancelada',
          canceladaEm: '2026-11-26T15:00:00.000Z',
          canceladaPorNome: 'MARIA SILVA',
          motivoCancelamento: 'Venda registrada com erro no caixa',
          cancelamentoOrigem: 'erp',
          formaDevolucaoCancelamento: 'estorno_cartao',
          valeEmitido: null,
        } satisfies RespostaCancelarVenda,
      };
    if (url.pathname === `/api/vendas/${VENDA}`) return { corpo: FINALIZADA };
    return undefined;
  });
}

describe('Cancelar venda pelo ERP (F3-B11; D112, D113)', () => {
  it('sem vendas.cancelar a venda finalizada não mostra o botão', async () => {
    apiDoCancelamento(['vendas.ver']);
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    expect(await screen.findByRole('heading', { name: 'Venda L01-C01-000002' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelar venda' })).not.toBeInTheDocument();
  }, 30_000);

  it('com vendas.cancelar, a venda já cancelada (vinda da API) não mostra o botão', async () => {
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.cancelar'], lojas: LOJAS, todasLojas: true }),
      ({ url }) => (url.pathname === `/api/vendas/${VENDA}` ? { corpo: DETALHE } : undefined),
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    expect(await screen.findByRole('heading', { name: 'Venda L01-C01-000002' })).toBeInTheDocument();
    expect(screen.getByText('Venda cancelada')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelar venda' })).not.toBeInTheDocument();
  }, 30_000);

  it('caixa fechado: motivo de 15 a 255 e a forma de devolução (o vale desabilitado sem a v3 anunciada, F3-B50); grava e mostra a forma', async () => {
    const u = userEvent.setup();
    const { chamadas } = apiDoCancelamento(['vendas.ver', 'vendas.cancelar']);
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog', { name: 'Cancelar a venda L01-C01-000002' });
    expect(
      await within(modal).findByText(/os cascos vazios que o cliente trouxe voltam para ele/),
    ).toBeInTheDocument();
    const confirmar = within(modal).getByRole('button', { name: 'Cancelar venda' });
    expect(confirmar).toBeDisabled();
    expect(within(modal).getByRole('radio', { name: /Vale compra/ })).toBeDisabled();
    expect(within(modal).getByRole('radio', { name: /Vale compra/ })).toHaveAccessibleName(
      /disponível quando os caixas forem atualizados/,
    );
    await u.type(within(modal).getByRole('textbox', { name: /Motivo do cancelamento/ }), 'curto');
    await u.click(within(modal).getByRole('radio', { name: 'Estorno no cartão' }));
    expect(confirmar).toBeDisabled();
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo do cancelamento/ }),
      ' demais? nao: registrada com erro',
    );
    expect(confirmar).toBeEnabled();
    await u.click(confirmar);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const post = chamadas.find((c) => c.url.pathname.endsWith('/cancelar'))!;
    expect(post.corpo).toEqual({
      motivo: 'curto demais? nao: registrada com erro',
      formaDevolucao: 'estorno_cartao',
      confirmarAvisos: false,
      clienteValeId: null,
      contaCorrenteDevolucaoId: null,
    });
    expect(await screen.findByTestId('forma-devolucao')).toHaveTextContent(
      'Devolução ao cliente: Estorno no cartão',
    );
    expect(screen.getByText(/no ERP por MARIA SILVA/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelar venda' })).not.toBeInTheDocument();
  }, 30_000);

  it('dinheiro do cofre com o financeiro integrado (F4-B17): a conta padrão marcada e a escolhida vai no pedido', async () => {
    const u = userEvent.setup();
    const { chamadas } = apiDoCancelamento(['vendas.ver', 'vendas.cancelar'], {
      ...PREVIA,
      contasDevolucao: [
        { id: 'cc-cofre', descricao: 'Cofre – loja 1' },
        { id: 'cc-banco', descricao: 'Banco da empresa' },
      ],
      contaDevolucaoPadraoId: 'cc-cofre',
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog', { name: 'Cancelar a venda L01-C01-000002' });
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo do cancelamento/ }),
      'cliente desistiu da compra toda',
    );
    expect(within(modal).queryByRole('combobox', { name: /Conta de onde sai o dinheiro/ })).toBeNull();
    await u.click(within(modal).getByRole('radio', { name: 'Dinheiro do cofre' }));
    const conta = within(modal).getByRole('combobox', { name: /Conta de onde sai o dinheiro/ });
    expect(conta).toHaveValue('Cofre – loja 1');
    await u.click(conta);
    await u.click(await screen.findByRole('option', { name: 'Banco da empresa', hidden: true }));
    await u.click(within(modal).getByRole('button', { name: 'Cancelar venda' }));
    await waitFor(() => expect(chamadas.some((c) => c.url.pathname.endsWith('/cancelar'))).toBe(true));
    expect(chamadas.find((c) => c.url.pathname.endsWith('/cancelar'))!.corpo).toMatchObject({
      formaDevolucao: 'dinheiro_cofre',
      contaCorrenteDevolucaoId: 'cc-banco',
    });
  }, 30_000);

  it('venda com cascos emprestados (comodato, F3-B39): o modal pede para recolher os cascos do cliente', async () => {
    const u = userEvent.setup();
    apiDoCancelamento(['vendas.ver', 'vendas.cancelar'], { ...PREVIA, cascosARecolher: 2 });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog');
    expect(await within(modal).findByTestId('cascos-a-recolher')).toHaveTextContent(
      'Recolher 2 cascos emprestados do cliente',
    );
  }, 30_000);

  it('venda mista com vale (F3-B42; D215): "R$ X voltam ao vale" e a forma só para o resto', async () => {
    const u = userEvent.setup();
    apiDoCancelamento(['vendas.ver', 'vendas.cancelar'], {
      ...PREVIA,
      valorVoltaAoVale: '30.00',
      valorADevolver: '50.00',
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog');
    expect(await within(modal).findByTestId('volta-ao-vale')).toHaveTextContent(
      'R$ 30,00 voltam ao vale do cliente: o valor pago com vale volta ao saldo dele e só o resto (R$ 50,00) é devolvido de outra forma.',
    );
    expect(within(modal).getByText(/Devolver R\$ 50,00 ao cliente/)).toBeInTheDocument();
    expect(within(modal).getByRole('radio', { name: 'Dinheiro do cofre' })).toBeInTheDocument();
  }, 30_000);

  it('parte paga com vale já cancelado (F3-B50): o aviso de que não volta ao vale e entra na devolução', async () => {
    const u = userEvent.setup();
    apiDoCancelamento(['vendas.ver', 'vendas.cancelar'], {
      ...PREVIA,
      valorVoltaAoVale: '0.00',
      valorADevolver: '80.00',
      valorValeCancelado: '30.00',
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog');
    expect(await within(modal).findByTestId('vale-cancelado')).toHaveTextContent(
      'R$ 30,00 foram pagos com um vale que já foi cancelado: o valor não volta a ele (nenhum caixa o aceita mais) e entra na devolução ao cliente (R$ 80,00).',
    );
    expect(within(modal).queryByTestId('volta-ao-vale')).not.toBeInTheDocument();
  }, 30_000);

  it('venda paga só com vale (D215): não pede a forma de devolução e cancela sem ela', async () => {
    const u = userEvent.setup();
    const { chamadas } = apiDoCancelamento(['vendas.ver', 'vendas.cancelar'], {
      ...PREVIA,
      exigeFormaDevolucao: false,
      valorVoltaAoVale: '80.00',
      valorADevolver: '0.00',
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog');
    expect(await within(modal).findByTestId('volta-ao-vale')).toHaveTextContent(
      'R$ 80,00 voltam ao vale do cliente: o valor pago com vale volta ao saldo dele, e não há nada a devolver de outra forma.',
    );
    expect(within(modal).queryByRole('radio')).not.toBeInTheDocument();
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo do cancelamento/ }),
      'Venda registrada com erro no caixa',
    );
    await u.click(within(modal).getByRole('button', { name: 'Cancelar venda' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const post = chamadas.find((c) => c.url.pathname.endsWith('/cancelar'))!;
    expect(post.corpo).toEqual({
      motivo: 'Venda registrada com erro no caixa',
      formaDevolucao: null,
      confirmarAvisos: false,
      clienteValeId: null,
      contaCorrenteDevolucaoId: null,
    });
  }, 30_000);

  it('a baixa interna (F3-B52b): a marca e o motivo no detalhe; o modal diz que não há dinheiro a devolver e não pede a forma', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.cancelar'], lojas: LOJAS, todasLojas: true }),
      ({ url, metodo }) => {
        if (url.pathname === `/api/vendas/${VENDA}/cancelamento`)
          return {
            corpo: {
              ...PREVIA,
              exigeFormaDevolucao: false,
              baixaInterna: true,
              valorADevolver: '0.00',
            } satisfies PreviaCancelamentoVenda,
          };
        if (url.pathname === `/api/vendas/${VENDA}/cancelar` && metodo === 'POST')
          return { corpo: { ...DETALHE, baixaInterna: true } };
        if (url.pathname === `/api/vendas/${VENDA}`)
          return {
            corpo: {
              ...FINALIZADA,
              baixaInterna: true,
              observacao: 'Latas amassadas no estoque',
            } satisfies VendaDetalhe,
          };
        return undefined;
      },
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    expect(await screen.findByTestId('badge-baixa-interna')).toHaveTextContent('Baixa interna');
    expect(screen.getByTestId('aviso-baixa-interna')).toHaveTextContent('Motivo: Latas amassadas no estoque');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog');
    expect(await within(modal).findByTestId('cancelar-baixa-interna')).toHaveTextContent(
      'A mercadoria volta ao estoque; não há dinheiro a devolver.',
    );
    expect(within(modal).queryByRole('radio')).not.toBeInTheDocument();
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo do cancelamento/ }),
      'Baixa lançada no produto errado',
    );
    await u.click(within(modal).getByRole('button', { name: 'Cancelar venda' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const post = chamadas.find((c) => c.url.pathname.endsWith('/cancelar'))!;
    expect(post.corpo).toMatchObject({ motivo: 'Baixa lançada no produto errado', formaDevolucao: null });
  }, 30_000);

  it('sem comodato o modal não fala em recolher cascos', async () => {
    const u = userEvent.setup();
    apiDoCancelamento(['vendas.ver', 'vendas.cancelar']);
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog');
    await within(modal).findByRole('textbox', { name: /Motivo do cancelamento/ });
    expect(within(modal).queryByTestId('cascos-a-recolher')).not.toBeInTheDocument();
    expect(within(modal).queryByTestId('volta-ao-vale')).not.toBeInTheDocument();
  }, 30_000);

  it('caixa offline com eventos pendentes: o "estou ciente" libera o botão e vai na gravação; a versão só avisa', async () => {
    const u = userEvent.setup();
    const { chamadas } = apiDoCancelamento(['vendas.ver', 'vendas.cancelar'], {
      ...PREVIA,
      exigeFormaDevolucao: false,
      avisos: [
        {
          codigo: 'terminal_offline',
          mensagem:
            'O caixa 01 (PC do balcão) está offline com 2 evento(s) pendente(s): um cancelamento feito lá ainda pode chegar.',
          exigeConfirmacao: true,
        },
        {
          codigo: 'versao_sem_status',
          mensagem:
            'O caixa 01 está no PDV 0.13.0: o caixa só fica sabendo do cancelamento a partir do PDV 0.14.0.',
          exigeConfirmacao: false,
        },
      ],
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog');
    expect(
      await within(modal).findByText(/está offline com 2 evento\(s\) pendente\(s\)/),
    ).toBeInTheDocument();
    expect(within(modal).getByText(/PDV 0.13.0/)).toBeInTheDocument();
    expect(within(modal).queryByRole('radiogroup')).not.toBeInTheDocument();
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo do cancelamento/ }),
      'Venda registrada com erro no caixa',
    );
    const confirmar = within(modal).getByRole('button', { name: 'Cancelar venda' });
    expect(confirmar).toBeDisabled();
    await u.click(within(modal).getByRole('checkbox', { name: /Estou ciente/ }));
    await u.click(confirmar);
    await waitFor(() => expect(chamadas.some((c) => c.url.pathname.endsWith('/cancelar'))).toBe(true));
    expect(chamadas.find((c) => c.url.pathname.endsWith('/cancelar'))!.corpo).toEqual({
      motivo: 'Venda registrada com erro no caixa',
      formaDevolucao: null,
      confirmarAvisos: true,
      clienteValeId: null,
      contaCorrenteDevolucaoId: null,
    });
  }, 30_000);

  it('409 de novo aviso a confirmar: relê a prévia e desmarca o "Estou ciente"', async () => {
    const u = userEvent.setup();
    const previa: PreviaCancelamentoVenda = {
      ...PREVIA,
      exigeFormaDevolucao: false,
      avisos: [
        {
          codigo: 'eventos_pendentes',
          mensagem: 'O caixa 01 está com 1 evento(s) pendente(s) para enviar.',
          exigeConfirmacao: true,
        },
      ],
    };
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.cancelar'], lojas: LOJAS, todasLojas: true }),
      ({ url, metodo }) => {
        if (url.pathname === `/api/vendas/${VENDA}/cancelamento`) return { corpo: previa };
        if (url.pathname === `/api/vendas/${VENDA}/cancelar` && metodo === 'POST')
          return {
            status: 409,
            corpo: {
              codigo: 'CONFLITO',
              mensagem: 'O caixa 01 está offline: um cancelamento feito lá ainda pode chegar.',
              detalhes: { codigo: 'CONFIRMAR_AVISOS', avisos: previa.avisos },
            },
          };
        if (url.pathname === `/api/vendas/${VENDA}`) return { corpo: FINALIZADA };
        return undefined;
      },
    );
    const previas = () => chamadas.filter((c) => c.url.pathname.endsWith('/cancelamento')).length;
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog');
    await u.type(
      await within(modal).findByRole('textbox', { name: /Motivo do cancelamento/ }),
      'Venda registrada com erro no caixa',
    );
    const ciente = within(modal).getByRole('checkbox', { name: /Estou ciente/ });
    await u.click(ciente);
    expect(previas()).toBe(1);
    await u.click(within(modal).getByRole('button', { name: 'Cancelar venda' }));
    expect(await within(modal).findByText(/está offline: um cancelamento feito lá/)).toBeInTheDocument();
    await waitFor(() => expect(previas()).toBe(2));
    expect(ciente).not.toBeChecked();
    expect(within(modal).getByRole('button', { name: 'Cancelar venda' })).toBeDisabled();
  }, 30_000);

  it('409 de venda já cancelada por outro usuário: o modal mostra o bloqueio e o detalhe atrás dele se atualiza', async () => {
    const u = userEvent.setup();
    let canceladaPorOutro = false;
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.cancelar'], lojas: LOJAS, todasLojas: true }),
      ({ url, metodo }) => {
        if (url.pathname === `/api/vendas/${VENDA}/cancelamento`)
          return {
            corpo: canceladaPorOutro
              ? {
                  ...PREVIA,
                  podeCancelar: false,
                  exigeFormaDevolucao: false,
                  bloqueio: {
                    codigo: 'ja_cancelada',
                    mensagem: 'A venda L01-C01-000002 já está cancelada (no ERP).',
                  },
                }
              : PREVIA,
          };
        if (url.pathname === `/api/vendas/${VENDA}/cancelar` && metodo === 'POST') {
          canceladaPorOutro = true;
          return {
            status: 409,
            corpo: {
              codigo: 'CONFLITO',
              mensagem: 'A venda L01-C01-000002 já está cancelada (no ERP).',
              detalhes: { codigo: 'ja_cancelada' },
            },
          };
        }
        if (url.pathname === `/api/vendas/${VENDA}`)
          return { corpo: canceladaPorOutro ? { ...DETALHE, cancelamentoOrigem: 'erp' } : FINALIZADA };
        return undefined;
      },
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog');
    await u.type(
      await within(modal).findByRole('textbox', { name: /Motivo do cancelamento/ }),
      'Venda registrada com erro no caixa',
    );
    await u.click(within(modal).getByRole('radio', { name: 'Dinheiro do cofre' }));
    await u.click(within(modal).getByRole('button', { name: 'Cancelar venda' }));
    expect(await within(modal).findByText(/já está cancelada \(no ERP\)/)).toBeInTheDocument();
    await waitFor(() =>
      expect(chamadas.filter((c) => c.url.pathname === `/api/vendas/${VENDA}`).length).toBe(2),
    );
    await u.click(within(modal).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Venda cancelada')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelar venda' })).not.toBeInTheDocument();
  }, 30_000);

  it('sessão ainda aberta: o modal mostra o bloqueio ("cancele no caixa") e não oferece o formulário', async () => {
    const u = userEvent.setup();
    apiDoCancelamento(['vendas.ver', 'vendas.cancelar'], {
      ...PREVIA,
      podeCancelar: false,
      exigeFormaDevolucao: false,
      bloqueio: {
        codigo: 'sessao_aberta',
        mensagem: 'A sessão do caixa 01 desta venda ainda está aberta: cancele no caixa.',
      },
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog');
    expect(await within(modal).findByText(/cancele no caixa/)).toBeInTheDocument();
    expect(within(modal).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(modal).queryByRole('button', { name: 'Cancelar venda' })).not.toBeInTheDocument();
  }, 30_000);
});

describe('Cancelar venda com vale e as trocas da venda (F3-B50; D230, D231)', () => {
  const VALE = {
    validadeDias: 90,
    exigeClienteAcima: '50.00',
    exigeCliente: true,
    exigeConferencia: true,
    clienteId: null,
    clienteNome: null,
  };

  it('com a forma vale oferecida: pede o cliente acima do limite, mostra os 4 dígitos uma vez e não os guarda na venda', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({
        permissoes: ['vendas.ver', 'vendas.cancelar', 'pessoas.ver'],
        lojas: LOJAS,
        todasLojas: true,
      }),
      ({ url, metodo }) => {
        if (url.pathname === `/api/vendas/${VENDA}/cancelamento`)
          return {
            corpo: {
              ...PREVIA,
              formasDevolucao: ['dinheiro_cofre', 'estorno_cartao', 'estorno_pix', 'vale'],
              vale: VALE,
            } satisfies PreviaCancelamentoVenda,
          };
        if (url.pathname === '/api/pessoas')
          return {
            corpo: {
              itens: [
                {
                  id: 'cli1',
                  codigo: 12,
                  tipo: 'PF',
                  nome: 'CLIENTE DO VALE',
                  apelido: null,
                  cpfCnpj: null,
                  ativa: true,
                },
              ],
              total: 1,
              pagina: 1,
              tamanho: 20,
            },
          };
        if (url.pathname === `/api/vendas/${VENDA}/cancelar` && metodo === 'POST')
          return {
            corpo: {
              ...FINALIZADA,
              status: 'cancelada',
              canceladaEm: '2026-12-26T15:00:00.000Z',
              cancelamentoOrigem: 'erp',
              formaDevolucaoCancelamento: 'vale',
              valeEmitido: {
                id: 'vale1',
                codigo: 'VC010000000003',
                valor: '80.00',
                validade: '2027-03-26',
                conferencia: '4821',
                lojaNome: 'Loja 1 - Centro',
                pessoaNome: 'CLIENTE DO VALE',
                emitidoEm: '2026-12-26T15:00:00.000Z',
                fraseBloqueio: 'Não é válido como dinheiro',
                rodape: null,
              },
            } satisfies RespostaCancelarVenda,
          };
        if (url.pathname === `/api/vendas/${VENDA}`) return { corpo: FINALIZADA };
        return undefined;
      },
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Cancelar venda' }));
    const modal = await screen.findByRole('dialog');
    await u.type(
      await within(modal).findByRole('textbox', { name: /Motivo do cancelamento/ }),
      'Venda registrada com erro no caixa',
    );
    const vale = within(modal).getByRole('radio', { name: /Vale compra/ });
    expect(vale).toBeEnabled();
    await u.click(vale);
    expect(within(modal).getByTestId('vale-a-emitir')).toHaveTextContent('válido por 90 dias');
    const confirmar = within(modal).getByRole('button', { name: 'Cancelar venda' });
    // Acima de R$ 50,00 e sem cliente na venda: o cliente do vale é obrigatório.
    expect(confirmar).toBeDisabled();
    await u.type(within(modal).getByRole('combobox', { name: /Cliente do vale/ }), 'CLI');
    await u.click(await screen.findByRole('option', { name: /CLIENTE DO VALE/, hidden: true }));
    expect(confirmar).toBeEnabled();
    await u.click(confirmar);
    const emitido = await within(modal).findByTestId('vale-emitido');
    expect(emitido).toHaveTextContent('Vale VC010000000003 emitido');
    expect(within(emitido).getByTestId('conferencia-vale')).toHaveTextContent('4821');
    expect(chamadas.find((c) => c.url.pathname.endsWith('/cancelar'))!.corpo).toEqual({
      motivo: 'Venda registrada com erro no caixa',
      formaDevolucao: 'vale',
      confirmarAvisos: false,
      clienteValeId: 'cli1',
      contaCorrenteDevolucaoId: null,
    });
    expect(within(modal).getByRole('button', { name: 'Imprimir vale' })).toBeInTheDocument();
    await u.click(within(modal).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // Os dígitos não ficam na página nem no cache da venda.
    expect(await screen.findByTestId('forma-devolucao')).toHaveTextContent('Vale compra');
    expect(document.body).not.toHaveTextContent('4821');
  }, 30_000);

  it('o bloco Trocas e o alerta da venda com o "Ciente" (vendas.cancelar)', async () => {
    const u = userEvent.setup();
    const alerta = {
      id: 'al1',
      tipo: 'CANCELAMENTO_DE_VENDA_COM_TROCA',
      severidade: 'critico',
      titulo: 'Venda trocada cancelada no caixa 01',
      mensagem: 'O caixa cancelou a venda depois da troca.',
      lojaNome: 'Loja 1 - Centro',
      criadoEm: '2026-12-20T14:00:00.000Z',
      resolvidoEm: null,
      resolvidoPorNome: null,
      resolucao: null,
    };
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.cancelar'], lojas: LOJAS, todasLojas: true }),
      ({ url, metodo }) => {
        if (url.pathname === '/api/vendas/alertas/al1/ciente' && metodo === 'POST') return { status: 204 };
        if (url.pathname === `/api/vendas/${VENDA}`)
          return {
            corpo: {
              ...DETALHE,
              alertas: [alerta],
              trocas: [
                {
                  id: 'tr1',
                  codigo: 7,
                  origem: 'pdv',
                  status: 'registrada',
                  lojaId: 'l1',
                  lojaNome: 'Loja 1 - Centro',
                  numeroCaixa: 1,
                  ocorridaEm: '2026-10-30T10:00:00.000Z',
                  vendaOrigemId: VENDA,
                  vendaOrigemNumero: 'L01-C01-000002',
                  semVendaOrigem: false,
                  vendaNovaId: null,
                  vendaNovaNumero: null,
                  clienteId: null,
                  clienteNome: null,
                  operadorNome: 'MARIA',
                  autorizadoPorNome: 'GERENTE',
                  motivo: 'Lata amassada',
                  resolucao: 'vale_troca',
                  valorTotal: '5.00',
                  valeId: 'vale9',
                  valeCodigo: 'VC010100000009',
                  canceladaEm: null,
                  motivoCancelamento: null,
                  itens: [
                    {
                      id: 'it1',
                      sequencia: 1,
                      produtoId: 'p1',
                      produtoCodigo: 7,
                      produtoNome: 'CERV BRAHMA LT 350ML',
                      quantidade: '1.000',
                      valorUnitario: '5.0000',
                      valorTotal: '5.00',
                      destino: 'avaria',
                      motivo: null,
                    },
                  ],
                  alertas: [],
                },
              ],
            } satisfies VendaDetalhe,
          };
        return undefined;
      },
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    const trocas = await screen.findByTestId('trocas-da-venda');
    expect(trocas).toHaveTextContent('Trocas (1)');
    expect(within(trocas).getByRole('link', { name: 'Troca 7' })).toHaveAttribute(
      'href',
      '/vendas/trocas/tr1',
    );
    expect(within(trocas).getByRole('link', { name: 'VC010100000009' })).toHaveAttribute(
      'href',
      '/vendas/vales/vale9',
    );
    expect(within(trocas).getByRole('table', { name: 'Itens da troca 7' })).toHaveTextContent('Avaria');
    const alertas = screen.getByTestId('alertas-vendas');
    expect(alertas).toHaveTextContent('Venda trocada cancelada no caixa 01');
    await u.click(within(alertas).getByRole('button', { name: 'Ciente' }));
    const modal = await screen.findByRole('dialog', { name: 'Ciente do alerta' });
    await u.type(
      within(modal).getByRole('textbox', { name: /O que foi conferido/ }),
      'Conferido com o cliente',
    );
    await u.click(within(modal).getByRole('button', { name: 'Ciente' }));
    await waitFor(() =>
      expect(chamadas.find((c) => c.url.pathname === '/api/vendas/alertas/al1/ciente')?.corpo).toEqual({
        resolucao: 'Conferido com o cliente',
      }),
    );
  }, 30_000);

  it('sem vendas.cancelar, o alerta aparece sem o "Ciente"', async () => {
    simularApi(...rotasSessao({ permissoes: ['vendas.ver'], lojas: LOJAS, todasLojas: true }), ({ url }) =>
      url.pathname === `/api/vendas/${VENDA}`
        ? {
            corpo: {
              ...DETALHE,
              alertas: [
                {
                  id: 'al1',
                  tipo: 'CANCELAMENTO_DE_VENDA_COM_TROCA',
                  severidade: 'critico',
                  titulo: 'Venda trocada cancelada no caixa 01',
                  mensagem: null,
                  lojaNome: null,
                  criadoEm: '2026-12-20T14:00:00.000Z',
                  resolvidoEm: null,
                  resolvidoPorNome: null,
                  resolucao: null,
                },
              ],
            } satisfies VendaDetalhe,
          }
        : undefined,
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    const alertas = await screen.findByTestId('alertas-vendas');
    expect(within(alertas).queryByRole('button', { name: 'Ciente' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('trocas-da-venda')).not.toBeInTheDocument();
  }, 30_000);
});

describe('<DetalheVenda> com o financeiro da venda (F4-B15b; ERP 14.10)', () => {
  it('o FINANCEIRO_PENDENTE aparece sem o "Ciente" (fecha sozinho), e a aba Financeiro lista as contas com o link', async () => {
    const u = userEvent.setup();
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.cancelar'], lojas: LOJAS, todasLojas: true }),
      ({ url }) =>
        url.pathname === `/api/vendas/${VENDA}`
          ? {
              corpo: {
                ...DETALHE,
                alertas: [
                  {
                    id: 'al2',
                    tipo: ALERTA_FINANCEIRO_PENDENTE,
                    severidade: 'critico',
                    titulo: 'Financeiro da venda L01-C01-000002 pendente',
                    mensagem: 'A forma "Cartão de Débito" não tem conta corrente.',
                    lojaNome: null,
                    criadoEm: '2026-12-20T14:00:00.000Z',
                    resolvidoEm: null,
                    resolvidoPorNome: null,
                    resolucao: null,
                  },
                ],
                contas: [
                  {
                    id: 'c0000000-0000-7000-8000-000000000001',
                    codigo: 42,
                    tipo: 'receber',
                    descricao: 'Venda L01-C01-000002 · Cartão de Crédito',
                    valorTotal: '90.00',
                    pagamentoVendaId: null,
                  },
                ],
              } satisfies VendaDetalhe,
            }
          : undefined,
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    const alertas = await screen.findByTestId('alertas-vendas');
    expect(within(alertas).getByText(/Financeiro da venda L01-C01-000002 pendente/)).toBeInTheDocument();
    expect(within(alertas).queryByRole('button', { name: 'Ciente' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('tab', { name: 'Financeiro' }));
    const contas = await screen.findByTestId('contas-da-venda');
    expect(within(contas).getByRole('link', { name: 'A receber nº 42' })).toHaveAttribute(
      'href',
      '/financeiro/contas-receber/c0000000-0000-7000-8000-000000000001',
    );
    expect(contas).toHaveTextContent('Venda L01-C01-000002 · Cartão de Crédito');
  }, 30_000);

  it('o FINANCEIRO_PENDENTE fechado sozinho (sem "Ciente") aparece como "Resolvido", não como "Ciente"', async () => {
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.cancelar'], lojas: LOJAS, todasLojas: true }),
      ({ url }) =>
        url.pathname === `/api/vendas/${VENDA}`
          ? {
              corpo: {
                ...DETALHE,
                alertas: [
                  {
                    id: 'al3',
                    tipo: ALERTA_FINANCEIRO_PENDENTE,
                    severidade: 'critico',
                    titulo: 'Financeiro da venda L01-C01-000002 pendente',
                    mensagem: 'A forma "Cartão de Débito" não tem conta corrente.',
                    lojaNome: null,
                    criadoEm: '2026-12-20T14:00:00.000Z',
                    resolvidoEm: '2026-12-21T09:30:00.000Z',
                    resolvidoPorNome: null,
                    resolucao: 'O financeiro da venda foi gerado.',
                  },
                ],
              } satisfies VendaDetalhe,
            }
          : undefined,
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    const alertas = await screen.findByTestId('alertas-vendas');
    expect(within(alertas).getByText('Resolvido')).toBeInTheDocument();
    expect(
      within(alertas).getByText(/Resolvido em .*: O financeiro da venda foi gerado\./),
    ).toBeInTheDocument();
    expect(within(alertas).queryByText(/Ciente/)).not.toBeInTheDocument();
    expect(within(alertas).queryByRole('button', { name: 'Ciente' })).not.toBeInTheDocument();
  }, 30_000);

  it('o LIMITE_CREDITO_EXCEDIDO (F4-B24): sem "Ciente", com o link ao cliente e só às outras vendas do alerta', async () => {
    const OUTRA = '01928f3a-0000-7000-8000-0000000000d2';
    simularApi(
      ...rotasSessao({
        permissoes: ['vendas.ver', 'vendas.cancelar', 'contas_receber.ver'],
        lojas: LOJAS,
        todasLojas: true,
      }),
      ({ url }) =>
        url.pathname === `/api/vendas/${VENDA}`
          ? {
              corpo: {
                ...DETALHE,
                alertas: [
                  {
                    id: 'al4',
                    tipo: ALERTA_LIMITE_CREDITO_EXCEDIDO,
                    severidade: 'aviso',
                    titulo: 'Cliente JOÃO DA SILVA acima do limite de crédito',
                    mensagem:
                      'O saldo em aberto (R$ 600,00) está acima do limite de crédito (R$ 500,00) em R$ 100,00.',
                    lojaNome: 'Loja 1 - Centro',
                    criadoEm: '2026-12-20T14:00:00.000Z',
                    resolvidoEm: null,
                    resolvidoPorNome: null,
                    resolucao: null,
                    pessoa: { id: 'pe1', nome: 'JOÃO DA SILVA' },
                    vendas: [
                      { id: OUTRA, numeroExibicao: 'L01-C02-000007' },
                      { id: VENDA, numeroExibicao: 'L01-C01-000002' },
                    ],
                  },
                ],
              } satisfies VendaDetalhe,
            }
          : undefined,
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    const alertas = await screen.findByTestId('alertas-vendas');
    expect(alertas).toHaveTextContent('está acima do limite de crédito');
    const ligacoes = within(alertas).getByTestId('ligacoes-alerta');
    expect(within(ligacoes).getByRole('link', { name: 'Cliente JOÃO DA SILVA' })).toHaveAttribute(
      'href',
      '/pessoas/pe1',
    );
    expect(within(ligacoes).getByRole('link', { name: 'L01-C02-000007' })).toHaveAttribute(
      'href',
      `/vendas/${OUTRA}`,
    );
    // A venda da tela fica sem link para ela mesma.
    expect(within(ligacoes).queryByRole('link', { name: 'L01-C01-000002' })).not.toBeInTheDocument();
    expect(within(alertas).queryByRole('button', { name: 'Ciente' })).not.toBeInTheDocument();
  }, 30_000);

  it('sem contas geradas, a aba Financeiro não mostra o bloco', async () => {
    const u = userEvent.setup();
    simularApi(...rotasSessao({ permissoes: ['vendas.ver'], lojas: LOJAS, todasLojas: true }), ({ url }) =>
      url.pathname === `/api/vendas/${VENDA}` ? { corpo: DETALHE } : undefined,
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('tab', { name: 'Financeiro' }));
    await screen.findByRole('table', { name: 'Pagamentos da venda' });
    expect(screen.queryByTestId('contas-da-venda')).not.toBeInTheDocument();
  }, 30_000);
});

const SESSAO_DETALHE: SessaoCaixaDetalhe = {
  id: SESSAO,
  lojaId: CENTRO,
  lojaCodigo: 1,
  lojaNome: 'Loja 1 - Centro',
  lojaTreino: false,
  numeroCaixa: 1,
  diaOperacional: '2026-10-29',
  abertaEm: '2026-10-29T11:00:00.000Z',
  fechadaEm: '2026-10-29T23:05:00.000Z',
  operadorNome: 'MARIA',
  usuarioSubsequenteNome: null,
  situacao: 'fechada',
  tipoFechamento: 'fechamento',
  valorCaixa: '0.00',
  totalCalculado: '260.00',
  totalInformado: '258.50',
  diferenca: '-1.50',
  totalConferido: null,
  diferencaConferida: null,
  caixaId: 'c1',
  terminalId: 't1',
  terminalDescricao: 'PC do balcão',
  operadorId: 'u1',
  fundoTroco: '150.00',
  aberturaAutomatica: false,
  sessaoAnteriorId: null,
  valorRecebidoAnterior: null,
  diferencaRecebimento: null,
  fechamentoForcadoMotivo: null,
  fechamento: {
    id: 'fc1',
    tipo: 'fechamento',
    zeraCaixa: true,
    ocorridoEm: '2026-10-29T23:05:00.000Z',
    fechamentoCego: true,
    recontagem: false,
    justificativa: null,
    usuarioAnteriorNome: 'MARIA',
    usuarioSubsequenteNome: null,
    resumo: {},
  },
  formas: [
    {
      formaPagamentoId: 'f1',
      descricaoForma: 'Dinheiro',
      tipoForma: 'dinheiro',
      valorCalculado: '225.00',
      valorInformado: '223.50',
      diferenca: '-1.50',
      quantidadePagamentos: 2,
    },
    {
      formaPagamentoId: 'f2',
      descricaoForma: 'PIX',
      tipoForma: 'pix',
      valorCalculado: '35.00',
      valorInformado: '35.00',
      diferenca: '0.00',
      quantidadePagamentos: 2,
    },
  ],
  calculoDinheiro: {
    fundoTroco: '150.00',
    vendasDinheiro: '65.00',
    trocoOutrasFormas: '0.00',
    reforcos: '50.00',
    sangrias: '0.00',
    estornosDinheiro: '40.00',
    devolucoes: '0.00',
    recebimentosCrediarioDinheiro: '0.00',
    esperado: '225.00',
    sangriaFechamento: '223.50',
  },
  movimentos: [
    {
      id: 'm1',
      tipo: 'sangria',
      ocorridoEm: '2026-10-29T15:20:00.000Z',
      valor: '1000.00',
      formaPagamentoDescricao: null,
      quemRetira: 'CARLOS',
      observacao: 'Depósito banco',
      cancelado: true,
    },
  ],
  vendas: {
    quantidade: 2,
    total: '60.00',
    canceladas: 1,
    totalCanceladas: '80.00',
    baixasInternas: 0,
    totalBaixasInternas: '0.00',
  },
  conferencia: null,
  toleranciaConferencia: '0.00',
  motivoSemConferencia: null,
  avisosConferencia: [],
  quebraSobra: [],
};

describe('<DetalheFechamentoCaixa> (ERP 14.9, C12; O3)', () => {
  it('formas com calculado × informado × diferença, o esperado na gaveta e o link das vendas da sessão', async () => {
    simularApi(
      ...rotasSessao({ permissoes: ['fechamentos_caixa.ver', 'vendas.ver'], lojas: LOJAS, todasLojas: true }),
      ({ url }) => (url.pathname === `/api/sessoes-caixa/${SESSAO}` ? { corpo: SESSAO_DETALHE } : undefined),
    );
    renderizarComSessao(
      <DetalheFechamentoCaixa />,
      `/financeiro/fechamentos-caixa/${SESSAO}`,
      'financeiro/fechamentos-caixa/:id',
    );
    const formas = await screen.findByRole('table', { name: 'Resumo por forma de pagamento' });
    const dinheiro = within(formas).getByText('Dinheiro').closest('tr')!;
    expect(dinheiro).toHaveTextContent('R$ 225,00');
    expect(dinheiro).toHaveTextContent('R$ 223,50');
    expect(dinheiro).toHaveTextContent('R$ -1,50');
    expect(screen.getByTestId('esperado-gaveta')).toHaveTextContent('R$ 225,00');
    expect(screen.queryByText(/ainda falta chegar/)).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Movimentos da sessão' })).toHaveTextContent(
      'Sangria (cancelado)',
    );
    expect(screen.getByRole('link', { name: 'Ver as vendas da sessão' })).toHaveAttribute(
      'href',
      `/vendas?sessaoCaixaId=${SESSAO}&lojaId=${CENTRO}&dataInicial=&dataFinal=`,
    );
  }, 30_000);

  it('as baixas internas da sessão à parte das vendas (F3-B52b; PDV 16.14)', async () => {
    simularApi(
      ...rotasSessao({ permissoes: ['fechamentos_caixa.ver'], lojas: LOJAS, todasLojas: true }),
      ({ url }) =>
        url.pathname === `/api/sessoes-caixa/${SESSAO}`
          ? {
              corpo: {
                ...SESSAO_DETALHE,
                vendas: { ...SESSAO_DETALHE.vendas, baixasInternas: 2, totalBaixasInternas: '15.00' },
              },
            }
          : undefined,
    );
    renderizarComSessao(
      <DetalheFechamentoCaixa />,
      `/financeiro/fechamentos-caixa/${SESSAO}`,
      'financeiro/fechamentos-caixa/:id',
    );
    expect(await screen.findByTestId('baixas-internas-sessao')).toHaveTextContent(
      '2 · R$ 15,00 a preço de venda (fora das vendas)',
    );
  }, 30_000);

  it('o calculado do PDV diferente do refeito na nuvem avisa evento da sessão ainda por chegar', async () => {
    simularApi(
      ...rotasSessao({ permissoes: ['fechamentos_caixa.ver'], lojas: LOJAS, todasLojas: true }),
      ({ url }) =>
        url.pathname === `/api/sessoes-caixa/${SESSAO}`
          ? {
              corpo: {
                ...SESSAO_DETALHE,
                calculoDinheiro: { ...SESSAO_DETALHE.calculoDinheiro, esperado: '185.00' },
                // A tela lê o alerta do aviso da API (a comparação decimal fica lá), não compara o texto.
                avisosConferencia: [
                  {
                    codigo: 'calculo_divergente',
                    mensagem:
                      'O caixa calculou R$ 225,00 em dinheiro e o cálculo da nuvem dá R$ 185,00: ainda falta chegar (ou está retido) algum evento desta sessão.',
                  },
                ],
              },
            }
          : undefined,
    );
    renderizarComSessao(
      <DetalheFechamentoCaixa />,
      `/financeiro/fechamentos-caixa/${SESSAO}`,
      'financeiro/fechamentos-caixa/:id',
    );
    expect(await screen.findByText(/ainda falta chegar/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ver as vendas da sessão' })).not.toBeInTheDocument();
  }, 30_000);
});

describe('<DetalheFechamentoCaixa> da sessão fechada pela nuvem (MD 3.12.1)', () => {
  const renderizar = (corpo: SessaoCaixaDetalhe) => {
    simularApi(
      ...rotasSessao({ permissoes: ['fechamentos_caixa.ver'], lojas: LOJAS, todasLojas: true }),
      ({ url }) => (url.pathname === `/api/sessoes-caixa/${SESSAO}` ? { corpo } : undefined),
    );
    renderizarComSessao(
      <DetalheFechamentoCaixa />,
      `/financeiro/fechamentos-caixa/${SESSAO}`,
      'financeiro/fechamentos-caixa/:id',
    );
  };

  it('sem o caixa.fechado: "Fechada pela nuvem" e o alerta de que o fechamento não chegou', async () => {
    renderizar({
      ...SESSAO_DETALHE,
      situacao: 'fechada_forcado',
      fechamentoForcadoMotivo: 'substituicao_terminal',
      tipoFechamento: null,
      fechamento: null,
      formas: [],
    });
    expect(
      await screen.findByText(/Sessão fechada pela nuvem na substituição do terminal/),
    ).toHaveTextContent('o fechamento do caixa ainda não chegou');
    expect(screen.getByText('Fechada pela nuvem')).toBeInTheDocument();
  }, 30_000);

  it('com o fechamento tardio já gravado: "Fechada", sem o alerta, e a marca de que a nuvem fechou', async () => {
    renderizar({ ...SESSAO_DETALHE, situacao: 'fechada', fechamentoForcadoMotivo: 'substituicao_terminal' });
    expect(await screen.findByText(/o fechamento do caixa chegou depois/)).toBeInTheDocument();
    expect(screen.queryByText(/ainda não chegou/)).not.toBeInTheDocument();
    expect(screen.queryByText('Fechada pela nuvem')).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Resumo por forma de pagamento' })).toHaveTextContent(
      'R$ 223,50',
    );
  }, 30_000);
});

describe('Dashboard com loja de treino (O10)', () => {
  it('"Incluir loja de treino" manda treino=incluir; o card de vendas leva à listagem do mês', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['dashboard.ver', 'vendas.ver'], lojas: LOJAS, todasLojas: true }),
      ({ url }) =>
        url.pathname === '/api/dashboard'
          ? {
              corpo: {
                mes: '2026-10',
                rotuloMes: 'Outubro/2026',
                lojaId: null,
                geradoEm: '2026-10-30T15:00:00.000Z',
                pessoas: { ativas: 0, novasNoMes: 0 },
                produtos: { ativos: 0, semPreco: 0, ncmInvalido: 0 },
                vendas: {
                  total: '70.00',
                  quantidade: 2,
                  ticketMedio: '35.00',
                  // F3-B50A: uma troca de R$ 5,00 no mês (pelo dia da troca).
                  devolvido: '5.00',
                  liquido: '65.00',
                  porLoja: [
                    {
                      lojaId: TREINO,
                      lojaCodigo: 9,
                      lojaNome: 'Loja Treino',
                      lojaTreino: true,
                      totalDia: '0.00',
                      quantidadeDia: 0,
                      totalMes: '20.00',
                      quantidadeMes: 1,
                      // A troca de hoje (R$ 2,00) e a do mês (R$ 5,00, ela inclusa): cada uma na sua coluna.
                      devolvidoDia: '2.00',
                      devolvidoMes: '5.00',
                    },
                  ],
                },
                vendasPorDia: [],
                financeiro: null,
                pdvs: null,
                estoqueBaixo: null,
              },
            }
          : undefined,
    );
    renderizarComSessao(<Dashboard />, '/');
    const cards = await screen.findByTestId('cards-dashboard');
    expect(within(cards).getByText('R$ 70,00')).toBeInTheDocument();
    expect(within(cards).getByText(/devolvido R\$ 5,00 · líquido R\$ 65,00/)).toBeInTheDocument();
    // Sem mês escolhido, a API decide (mês do dia operacional da empresa, D7) e o campo mostra o que ela devolveu.
    const primeira = chamadas.find((c) => c.url.pathname === '/api/dashboard')!;
    expect(primeira.url.searchParams.has('mes')).toBe(false);
    expect(screen.getByLabelText('Mês/Ano')).toHaveTextContent(/outubro\/2026/i);
    expect(within(cards).getByRole('link', { name: 'Listagem' })).toHaveAttribute(
      'href',
      '/vendas?dataInicial=2026-10-01&dataFinal=2026-10-31&situacao=finalizada&lojaId=',
    );
    expect(screen.getByRole('table', { name: 'Vendas por loja' })).toHaveTextContent('treino');
    expect(screen.getByRole('table', { name: 'Vendas por loja' })).toHaveTextContent('Devolvido no mês');
    // O valor de cada coluna do devolvido (o "hoje" e o do mês não se trocam).
    const tabelaLojas = screen.getByRole('table', { name: 'Vendas por loja' });
    const titulos = [...tabelaLojas.querySelectorAll('thead th')].map((c) => c.textContent);
    const celulas = [...tabelaLojas.querySelectorAll('tbody tr:first-child td')].map((c) => c.textContent);
    expect(celulas[titulos.indexOf('Devolvido hoje')]).toBe('R$ 2,00');
    expect(celulas[titulos.indexOf('Devolvido no mês')]).toBe('R$ 5,00');
    await u.click(screen.getByRole('checkbox', { name: 'Incluir loja de treino' }));
    await u.click(screen.getByRole('button', { name: 'Filtrar' }));
    await waitFor(() =>
      expect(
        chamadas.some(
          (c) => c.url.pathname === '/api/dashboard' && c.url.searchParams.get('treino') === 'incluir',
        ),
      ).toBe(true),
    );
    // O link do card leva a listagem com a loja de treino junto, o mesmo recorte do total.
    await waitFor(() =>
      expect(
        within(screen.getByTestId('cards-dashboard')).getByRole('link', { name: 'Listagem' }),
      ).toHaveAttribute(
        'href',
        '/vendas?dataInicial=2026-10-01&dataFinal=2026-10-31&situacao=finalizada&treino=incluir&lojaId=',
      ),
    );
  }, 30_000);
});

/** A prévia da devolução no ERP (F3-B59): os 16 de R$ 80,00 devolvíveis, o vale-troca e o dinheiro. */
const PREVIA_DEVOLUCAO: PreviaDevolucaoVenda = {
  podeDevolver: true,
  bloqueio: null,
  avisos: [],
  itens: [
    {
      itemVendaId: 'i1',
      sequencia: 1,
      produtoId: 'p1',
      produtoCodigo: 7,
      descricao: 'CERV BRAHMA LT 350ML',
      unidade: 'UN',
      quantidade: '16.000',
      quantidadeDevolvida: '0.000',
      devolvivel: '16.000',
      valorLiquido: '80.00',
      kitGrupoId: null,
      kitDescricao: null,
      soValor: false,
    },
  ],
  kitParcial: false,
  resolucoes: ['vale_troca', 'dinheiro'],
  valorAPrazo: '0.00',
  vale: {
    validadeDias: 90,
    exigeClienteAcima: '0.00',
    exigeConferencia: true,
    clienteId: null,
    clienteNome: null,
  },
  contasDevolucao: [],
  contaDevolucaoPadraoId: null,
};

/** O POST da devolução: a resposta de cada chamada, na ordem (a que lança simula a rede caída). */
type RespostaPost = (n: number) => { status?: number; corpo?: unknown } | undefined;

function apiDaDevolucao(
  permissoes: string[],
  previa: PreviaDevolucaoVenda = PREVIA_DEVOLUCAO,
  post?: RespostaPost,
) {
  let posts = 0;
  return simularApi(...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: true }), ({ url, metodo }) => {
    if (url.pathname === `/api/vendas/${VENDA}/devolucoes/previa`) return { corpo: previa };
    if (url.pathname === '/api/pessoas')
      return {
        corpo: {
          itens: [
            {
              id: 'cli1',
              codigo: 12,
              tipo: 'PF',
              nome: 'CLIENTE DO VALE',
              apelido: null,
              cpfCnpj: null,
              ativa: true,
            },
          ],
          total: 1,
          pagina: 1,
          tamanho: 20,
        },
      };
    if (url.pathname === `/api/vendas/${VENDA}/devolucoes` && metodo === 'POST' && post) return post(++posts);
    if (url.pathname === `/api/vendas/${VENDA}/devolucoes` && metodo === 'POST')
      return {
        corpo: {
          ...FINALIZADA,
          devolucao: 'parcial',
          devolucaoGravada: {
            trocaId: 't1',
            codigo: 12,
            valorTotal: '15.00',
            valorADevolver: '15.00',
            valorAPrazoAbatido: '0.00',
            resolucao: 'vale_troca',
            jaExistia: false,
          },
          valeEmitido: {
            id: 'vale1',
            codigo: 'VC010000000004',
            tipo: 'vale_troca',
            valor: '15.00',
            validade: '2027-03-28',
            conferencia: '3907',
            lojaNome: 'Loja 1 - Centro',
            pessoaNome: null,
            emitidoEm: '2026-12-28T15:00:00.000Z',
            fraseBloqueio: null,
            rodape: null,
          },
        } satisfies RespostaDevolverVenda,
      };
    if (url.pathname === `/api/vendas/${VENDA}`) return { corpo: FINALIZADA };
    return undefined;
  });
}

describe('Devolver itens pelo ERP (F3-B59; D230, D245)', () => {
  it('sem vendas.cancelar não há o botão; a sessão aberta mostra o bloqueio da prévia', async () => {
    apiDaDevolucao(['vendas.ver']);
    const { unmount } = renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    expect(await screen.findByRole('heading', { name: 'Venda L01-C01-000002' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Devolver itens' })).not.toBeInTheDocument();
    unmount();

    const u = userEvent.setup();
    apiDaDevolucao(['vendas.ver', 'vendas.cancelar'], {
      ...PREVIA_DEVOLUCAO,
      podeDevolver: false,
      bloqueio: {
        codigo: 'sessao_aberta',
        mensagem: 'A sessão do caixa ainda está aberta: faça a troca no caixa.',
      },
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Devolver itens' }));
    const modal = await screen.findByRole('dialog', { name: 'Devolver itens da venda L01-C01-000002' });
    expect(await within(modal).findByText(/faça a troca no caixa/)).toBeInTheDocument();
  }, 30_000);

  it('a quantidade acima do devolvível trava; grava com o vale-troca e mostra os 4 dígitos uma vez', async () => {
    const u = userEvent.setup();
    const { chamadas } = apiDaDevolucao(['vendas.ver', 'vendas.cancelar']);
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Devolver itens' }));
    const modal = await screen.findByRole('dialog', { name: 'Devolver itens da venda L01-C01-000002' });
    const quantidade = await within(modal).findByRole('textbox', { name: /Quantidade a devolver/ });
    await u.type(quantidade, '17');
    expect(within(modal).getByText('Até 16')).toBeInTheDocument();
    await u.clear(quantidade);
    await u.type(quantidade, '3');
    expect(within(modal).getByTestId('total-devolucao')).toHaveTextContent('R$ 15,00');
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo da devolução/ }),
      'Cliente devolveu na loja',
    );
    const confirmar = within(modal).getByRole('button', { name: /^Devolver R\$/ });
    expect(confirmar).toBeDisabled();
    await u.click(within(modal).getByRole('radio', { name: 'Vale-troca' }));
    expect(within(modal).getByTestId('vale-a-emitir')).toHaveTextContent('vale-troca de R$ 15,00');
    expect(confirmar).toBeEnabled();
    await u.click(confirmar);
    expect(await within(modal).findByTestId('conferencia-vale')).toHaveTextContent('3907');
    expect(within(modal).getByText(/Imprima agora: este código não aparece de novo/)).toBeInTheDocument();
    expect(within(modal).getByText(/Vale-troca de/)).toBeInTheDocument();
    // Com o vale na tela, o Esc não fecha (os dígitos se perderiam); só o "Fechar".
    await u.keyboard('{Escape}');
    expect(
      screen.getByRole('dialog', { name: 'Devolver itens da venda L01-C01-000002' }),
    ).toBeInTheDocument();
    expect(within(modal).getByTestId('conferencia-vale')).toHaveTextContent('3907');
    const post = chamadas.find((c) => c.url.pathname.endsWith('/devolucoes') && c.metodo === 'POST')!;
    expect(post.corpo).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      motivo: 'Cliente devolveu na loja',
      resolucao: 'vale_troca',
      itens: [{ itemVendaId: 'i1', quantidade: '3', destino: 'estoque' }],
      confirmarAvisos: false,
      clienteValeId: null,
      contaCorrenteDevolucaoId: null,
    });
    await u.click(within(modal).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  }, 30_000);

  it('dinheiro com o financeiro integrado (F4-B17): a conta padrão marcada e a escolhida vai no pedido', async () => {
    const u = userEvent.setup();
    const { chamadas } = apiDaDevolucao(['vendas.ver', 'vendas.cancelar'], {
      ...PREVIA_DEVOLUCAO,
      contasDevolucao: [
        { id: 'cc-cofre', descricao: 'Cofre – loja 1' },
        { id: 'cc-banco', descricao: 'Banco da empresa' },
      ],
      contaDevolucaoPadraoId: 'cc-cofre',
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Devolver itens' }));
    const modal = await screen.findByRole('dialog', { name: 'Devolver itens da venda L01-C01-000002' });
    await u.type(await within(modal).findByRole('textbox', { name: /Quantidade a devolver/ }), '3');
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo da devolução/ }),
      'Cliente devolveu na loja',
    );
    expect(within(modal).queryByRole('combobox', { name: /Conta de onde sai o dinheiro/ })).toBeNull();
    await u.click(within(modal).getByRole('radio', { name: /^Dinheiro \(devolvido fora do caixa\)/ }));
    const conta = within(modal).getByRole('combobox', { name: /Conta de onde sai o dinheiro/ });
    expect(conta).toHaveValue('Cofre – loja 1');
    await u.click(conta);
    await u.click(await screen.findByRole('option', { name: 'Banco da empresa', hidden: true }));
    await u.click(within(modal).getByRole('button', { name: /^Devolver R\$/ }));
    await waitFor(() =>
      expect(chamadas.some((c) => c.url.pathname.endsWith('/devolucoes') && c.metodo === 'POST')).toBe(true),
    );
    expect(
      chamadas.find((c) => c.url.pathname.endsWith('/devolucoes') && c.metodo === 'POST')!.corpo,
    ).toMatchObject({ resolucao: 'dinheiro', contaCorrenteDevolucaoId: 'cc-banco' });
  }, 30_000);

  it('o combo pela metade avisa e não grava; o aviso do caixa pede o "Estou ciente"', async () => {
    const u = userEvent.setup();
    const combo = { kitGrupoId: 'g1', kitDescricao: 'COMBO WHISKY' };
    apiDaDevolucao(['vendas.ver', 'vendas.cancelar'], {
      ...PREVIA_DEVOLUCAO,
      avisos: [
        {
          codigo: 'versao_sem_status',
          mensagem: 'O caixa 01 está numa versão que não lê a devolução feita no ERP.',
          exigeConfirmacao: true,
        },
      ],
      itens: [
        {
          ...PREVIA_DEVOLUCAO.itens[0]!,
          ...combo,
          quantidade: '1.000',
          devolvivel: '1.000',
          valorLiquido: '90.00',
        },
        {
          ...PREVIA_DEVOLUCAO.itens[0]!,
          ...combo,
          itemVendaId: 'i2',
          sequencia: 2,
          descricao: 'GELO',
          quantidade: '2.000',
          devolvivel: '2.000',
          valorLiquido: '10.00',
        },
      ],
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Devolver itens' }));
    const modal = await screen.findByRole('dialog', { name: 'Devolver itens da venda L01-C01-000002' });
    await u.type(
      await within(modal).findByRole('textbox', { name: /Motivo da devolução/ }),
      'Cliente devolveu na loja',
    );
    await u.click(within(modal).getByRole('radio', { name: /Dinheiro/ }));
    const confirmar = within(modal).getByRole('button', { name: /^Devolver R\$/ });
    // Sem o "Estou ciente", travado.
    await u.click(within(modal).getByRole('button', { name: 'Devolver tudo de GELO' }));
    expect(confirmar).toBeDisabled();
    await u.click(within(modal).getByRole('checkbox', { name: /Estou ciente/ }));
    // Motivo, resolução e ciente prontos: só o combo pela metade trava.
    expect(within(modal).getByTestId('combo-incompleto')).toBeInTheDocument();
    expect(confirmar).toBeDisabled();
    await u.click(within(modal).getByRole('button', { name: 'Devolver tudo de CERV BRAHMA LT 350ML' }));
    expect(within(modal).queryByTestId('combo-incompleto')).not.toBeInTheDocument();
    expect(confirmar).toBeEnabled();
  }, 30_000);

  it('o "Tudo" de 1.200 unidades preenche sem o ponto de milhar e grava 1200', async () => {
    const u = userEvent.setup();
    const { chamadas } = apiDaDevolucao(
      ['vendas.ver', 'vendas.cancelar'],
      {
        ...PREVIA_DEVOLUCAO,
        itens: [
          {
            ...PREVIA_DEVOLUCAO.itens[0]!,
            quantidade: '1200.000',
            devolvivel: '1200.000',
            valorLiquido: '6000.00',
          },
        ],
      },
      () => ({
        corpo: {
          ...FINALIZADA,
          devolucao: 'total',
          devolucaoGravada: {
            trocaId: 't1',
            codigo: 13,
            valorTotal: '6000.00',
            valorADevolver: '6000.00',
            valorAPrazoAbatido: '0.00',
            resolucao: 'dinheiro',
            jaExistia: false,
          },
          valeEmitido: null,
        } satisfies RespostaDevolverVenda,
      }),
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Devolver itens' }));
    const modal = await screen.findByRole('dialog', { name: 'Devolver itens da venda L01-C01-000002' });
    await u.click(
      await within(modal).findByRole('button', { name: 'Devolver tudo de CERV BRAHMA LT 350ML' }),
    );
    expect(within(modal).getByRole('textbox', { name: /Quantidade a devolver/ })).toHaveValue('1200');
    expect(within(modal).queryByText(/^Até /)).not.toBeInTheDocument();
    expect(within(modal).getByTestId('total-devolucao')).toHaveTextContent('R$ 6.000,00');
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo da devolução/ }),
      'Cliente devolveu o pedido inteiro',
    );
    await u.click(within(modal).getByRole('radio', { name: /Dinheiro/ }));
    const confirmar = within(modal).getByRole('button', { name: /^Devolver R\$/ });
    expect(confirmar).toBeEnabled();
    await u.click(confirmar);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const post = chamadas.find((c) => c.url.pathname.endsWith('/devolucoes') && c.metodo === 'POST')!;
    expect(post.corpo).toMatchObject({
      itens: [{ itemVendaId: 'i1', quantidade: '1200', destino: 'estoque' }],
    });
  }, 30_000);

  it('o vale acima de pdv.vale_exige_cliente_acima pede o cliente do vale; abaixo, não', async () => {
    const u = userEvent.setup();
    const { chamadas } = apiDaDevolucao(['vendas.ver', 'vendas.cancelar', 'pessoas.ver'], {
      ...PREVIA_DEVOLUCAO,
      vale: { ...PREVIA_DEVOLUCAO.vale!, exigeClienteAcima: '50.00' },
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Devolver itens' }));
    const modal = await screen.findByRole('dialog', { name: 'Devolver itens da venda L01-C01-000002' });
    const quantidade = await within(modal).findByRole('textbox', { name: /Quantidade a devolver/ });
    await u.type(quantidade, '3');
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo da devolução/ }),
      'Cliente devolveu na loja',
    );
    await u.click(within(modal).getByRole('radio', { name: 'Vale-troca' }));
    const confirmar = within(modal).getByRole('button', { name: /^Devolver R\$/ });
    // R$ 15,00 não passa de R$ 50,00: sem o cliente do vale.
    expect(within(modal).queryByRole('combobox', { name: /Cliente do vale/ })).not.toBeInTheDocument();
    expect(confirmar).toBeEnabled();
    // R$ 80,00 passa: o cliente do vale é obrigatório.
    await u.clear(quantidade);
    await u.type(quantidade, '16');
    expect(confirmar).toBeDisabled();
    await u.type(within(modal).getByRole('combobox', { name: /Cliente do vale/ }), 'CLI');
    await u.click(await screen.findByRole('option', { name: /CLIENTE DO VALE/, hidden: true }));
    expect(confirmar).toBeEnabled();
    await u.click(confirmar);
    await within(modal).findByTestId('vale-emitido');
    const post = chamadas.find((c) => c.url.pathname.endsWith('/devolucoes') && c.metodo === 'POST')!;
    expect(post.corpo).toMatchObject({ resolucao: 'vale_troca', clienteValeId: 'cli1' });
  }, 30_000);

  it('a venda do ERP com a prazo (decisão 287): o valor abate primeiro o a prazo; sem nada a devolver, não pede a resolução', async () => {
    const u = userEvent.setup();
    const { chamadas } = apiDaDevolucao(
      ['vendas.ver', 'vendas.cancelar'],
      { ...PREVIA_DEVOLUCAO, valorAPrazo: '50.00' },
      () => ({
        corpo: {
          ...FINALIZADA,
          devolucao: 'parcial',
          devolucaoGravada: {
            trocaId: 't1',
            codigo: 14,
            valorTotal: '15.00',
            valorADevolver: '0.00',
            valorAPrazoAbatido: '15.00',
            resolucao: 'dinheiro',
            jaExistia: false,
          },
          valeEmitido: null,
        } satisfies RespostaDevolverVenda,
      }),
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Devolver itens' }));
    const modal = await screen.findByRole('dialog', { name: 'Devolver itens da venda L01-C01-000002' });
    const quantidade = await within(modal).findByRole('textbox', { name: /Quantidade a devolver/ });
    expect(within(modal).getByTestId('a-prazo-devolucao')).toHaveTextContent('R$ 50,00 a prazo');
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo da devolução/ }),
      'Cliente devolveu na loja',
    );
    // R$ 80,00: R$ 50,00 abatem o a prazo e R$ 30,00 voltam (o vale de R$ 30,00, não de R$ 80,00).
    await u.type(quantidade, '16');
    expect(within(modal).getByTestId('a-prazo-devolucao')).toHaveTextContent(
      'Abate do a prazo: R$ 50,00; volta ao cliente: R$ 30,00.',
    );
    // O valor da mercadoria não se chama "a devolver": o que volta e o botão dizem R$ 30,00.
    expect(within(modal).getByTestId('total-devolucao')).toHaveTextContent(
      'Valor da mercadoria devolvida: R$ 80,00 · Volta ao cliente: R$ 30,00',
    );
    expect(within(modal).getByTestId('total-devolucao')).not.toHaveTextContent('Total a devolver');
    expect(within(modal).getByRole('button', { name: 'Devolver R$ 30,00' })).toBeInTheDocument();
    await u.click(within(modal).getByRole('radio', { name: 'Vale-troca' }));
    expect(within(modal).getByTestId('vale-a-emitir')).toHaveTextContent('vale-troca de R$ 30,00');
    // R$ 15,00 cabem no a prazo: nada volta, sem a resolução nem o vale.
    await u.clear(quantidade);
    await u.type(quantidade, '3');
    expect(within(modal).getByTestId('a-prazo-devolucao')).toHaveTextContent(
      'Abate do a prazo: R$ 15,00; volta ao cliente: R$ 0,00.',
    );
    expect(within(modal).getByTestId('nada-a-devolver')).toBeInTheDocument();
    expect(within(modal).queryByRole('radio', { name: 'Vale-troca' })).not.toBeInTheDocument();
    expect(within(modal).queryByTestId('vale-a-emitir')).not.toBeInTheDocument();
    expect(within(modal).getByTestId('total-devolucao')).toHaveTextContent(
      'Valor da mercadoria devolvida: R$ 15,00 · Volta ao cliente: R$ 0,00',
    );
    expect(within(modal).queryByRole('button', { name: /^Devolver R\$/ })).not.toBeInTheDocument();
    const confirmar = within(modal).getByRole('button', { name: 'Devolver os itens' });
    expect(confirmar).toBeEnabled();
    await u.click(confirmar);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const post = chamadas.find((c) => c.url.pathname.endsWith('/devolucoes') && c.metodo === 'POST')!;
    expect(post.corpo).toMatchObject({ resolucao: null, itens: [{ itemVendaId: 'i1', quantidade: '3' }] });
  }, 30_000);

  it('a prévia velha (decisão 287): a API pede a resolução que a tela escondia, a prévia é relida e a escolha aparece', async () => {
    const u = userEvent.setup();
    // A prévia muda entre a leitura e a gravação: outra devolução da venda foi cancelada e o a prazo não abate mais.
    const previa = { ...PREVIA_DEVOLUCAO, valorAPrazo: '50.00' };
    const { chamadas } = apiDaDevolucao(['vendas.ver', 'vendas.cancelar'], previa, (n) => {
      if (n === 1) {
        previa.valorAPrazo = '0.00';
        return {
          status: 422,
          corpo: {
            codigo: 'REGRA',
            mensagem: 'Escolha como o valor volta ao cliente',
            campos: { resolucao: ['Escolha como o valor volta ao cliente'] },
          },
        };
      }
      return {
        corpo: {
          ...FINALIZADA,
          devolucao: 'parcial',
          devolucaoGravada: {
            trocaId: 't1',
            codigo: 15,
            valorTotal: '15.00',
            valorADevolver: '15.00',
            valorAPrazoAbatido: '0.00',
            resolucao: 'dinheiro',
            jaExistia: false,
          },
          valeEmitido: null,
        } satisfies RespostaDevolverVenda,
      };
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Devolver itens' }));
    const modal = await screen.findByRole('dialog', { name: 'Devolver itens da venda L01-C01-000002' });
    await u.type(await within(modal).findByRole('textbox', { name: /Quantidade a devolver/ }), '3');
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo da devolução/ }),
      'Cliente devolveu na loja',
    );
    expect(within(modal).getByTestId('nada-a-devolver')).toBeInTheDocument();
    await u.click(within(modal).getByRole('button', { name: 'Devolver os itens' }));
    // A prévia relida não tem mais a prazo: a escolha aparece com o erro da API, e o botão volta ao valor inteiro.
    expect(await within(modal).findByText('Escolha como o valor volta ao cliente')).toBeInTheDocument();
    await waitFor(() => expect(within(modal).queryByTestId('a-prazo-devolucao')).not.toBeInTheDocument());
    expect(within(modal).queryByTestId('nada-a-devolver')).not.toBeInTheDocument();
    expect(within(modal).getByTestId('total-devolucao')).toHaveTextContent('Total a devolver: R$ 15,00');
    expect(
      chamadas.filter((c) => c.url.pathname.endsWith('/devolucoes/previa')).length,
    ).toBeGreaterThanOrEqual(2);
    const confirmar = within(modal).getByRole('button', { name: 'Devolver R$ 15,00' });
    expect(confirmar).toBeDisabled();
    await u.click(within(modal).getByRole('radio', { name: /^Dinheiro/ }));
    await waitFor(() => expect(confirmar).toBeEnabled());
    await u.click(confirmar);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const posts = chamadas.filter((c) => c.url.pathname.endsWith('/devolucoes') && c.metodo === 'POST');
    expect(posts.map((c) => (c.corpo as { resolucao: string | null }).resolucao)).toEqual([null, 'dinheiro']);
  }, 30_000);

  it('a recusa troca o id; a rede caída e o 504 mantêm; a repetição já gravada com vale avisa e não fecha', async () => {
    const u = userEvent.setup();
    const { chamadas } = apiDaDevolucao(['vendas.ver', 'vendas.cancelar'], PREVIA_DEVOLUCAO, (n) => {
      if (n === 1)
        return { status: 409, corpo: { codigo: 'CONFLITO', mensagem: 'A situação da venda mudou.' } };
      if (n === 2) throw new TypeError('Failed to fetch');
      if (n === 3) return { status: 504, corpo: { codigo: 'ERRO', mensagem: 'Gateway Timeout' } };
      return {
        corpo: {
          ...FINALIZADA,
          devolucao: 'parcial',
          devolucaoGravada: {
            trocaId: 't1',
            codigo: 12,
            valorTotal: '15.00',
            valorADevolver: '15.00',
            valorAPrazoAbatido: '0.00',
            resolucao: 'vale_troca',
            jaExistia: true,
          },
          valeEmitido: null,
        } satisfies RespostaDevolverVenda,
      };
    });
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Devolver itens' }));
    const modal = await screen.findByRole('dialog', { name: 'Devolver itens da venda L01-C01-000002' });
    await u.type(await within(modal).findByRole('textbox', { name: /Quantidade a devolver/ }), '3');
    await u.type(
      within(modal).getByRole('textbox', { name: /Motivo da devolução/ }),
      'Cliente devolveu na loja',
    );
    await u.click(within(modal).getByRole('radio', { name: 'Vale-troca' }));
    const confirmar = within(modal).getByRole('button', { name: /^Devolver R\$/ });
    const ids = () =>
      chamadas
        .filter((c) => c.url.pathname.endsWith('/devolucoes') && c.metodo === 'POST')
        .map((c) => (c.corpo as { id: string }).id);
    await u.click(confirmar);
    expect(await within(modal).findByText('A situação da venda mudou.')).toBeInTheDocument();
    await waitFor(() => expect(confirmar).toBeEnabled());
    await u.click(confirmar);
    await waitFor(() => expect(ids()).toHaveLength(2));
    await waitFor(() => expect(confirmar).toBeEnabled());
    await u.click(confirmar);
    await waitFor(() => expect(ids()).toHaveLength(3));
    await waitFor(() => expect(confirmar).toBeEnabled());
    await u.click(confirmar);
    // A 409 trocou o id; depois da rede caída e do 504, o mesmo id volta à API.
    const [primeiro, segundo, terceiro, quarto] = ids();
    expect(segundo).not.toBe(primeiro);
    expect(terceiro).toBe(segundo);
    expect(quarto).toBe(segundo);
    // A repetição achou a devolução gravada: o vale existe, mas sem os 4 dígitos; o modal fica com o aviso.
    const aviso = await within(modal).findByTestId('vale-sem-digitos');
    expect(aviso).toHaveTextContent('A devolução 12 já tinha sido gravada');
    expect(aviso).toHaveTextContent('cancele esta devolução no bloco Trocas');
    await u.keyboard('{Escape}');
    expect(
      screen.getByRole('dialog', { name: 'Devolver itens da venda L01-C01-000002' }),
    ).toBeInTheDocument();
    await u.click(within(modal).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  }, 30_000);
});
