import type { AlertaValeDesconhecido, PaginaVales, ValeDetalhe } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ITENS_MENU } from '../../menu';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { FORMULARIOS_AUDITORIA } from '../auditoria/entidades';
import { DetalheVale, ListaVales } from './Vales';

/**
 * Vendas › Vales (F3-B50; ERP 15.4.4; D88, D214; README do ERP › decisão 121): a listagem com a situação derivada e o
 * saldo em aberto, os vales desconhecidos com o "Ciente", o detalhe com o extrato e as reservas, o cancelamento e a
 * liberação da reserva com o motivo; os 4 dígitos nunca aparecem.
 */

const LOJAS = [
  {
    id: '0190a000-0000-7000-8000-000000000001',
    codigo: 1,
    nome: 'Loja 1 - Centro',
    ativa: true,
    treino: false,
  },
];
const VALE = '0190a000-0000-7000-8000-0000000000a1';
const RESERVA = '0190a000-0000-7000-8000-0000000000b1';

const RESUMO = {
  id: VALE,
  codigo: 'VC010200000015',
  tipo: 'vale_compra',
  origemTipo: 'manual',
  pessoaId: null,
  pessoaNome: null,
  lojaId: LOJAS[0]!.id,
  lojaCodigo: 1,
  lojaNome: 'Loja 1 - Centro',
  numeroCaixa: 2,
  valorOriginal: '20.00',
  saldo: '12.00',
  validade: '2027-03-01',
  status: 'ativo',
  situacao: 'ativo' as const,
  emitidoEm: '2026-12-01T13:00:00.000Z',
};

const PAGINA: PaginaVales = {
  itens: [RESUMO, { ...RESUMO, id: 'v2', codigo: 'VC010200000016', saldo: '5.00', situacao: 'vencido' }],
  total: 2,
  pagina: 1,
  tamanho: 50,
  totais: { quantidade: 2, saldoEmAberto: '17.00' },
};

const DETALHE: ValeDetalhe = {
  ...RESUMO,
  terminalEmissaoId: 't1',
  terminalEmissaoDescricao: 'PC do balcão',
  emitidoPorNome: 'MARIA',
  origemId: null,
  origemVendaId: null,
  origemVendaNumero: null,
  comConferencia: true,
  canceladoEm: null,
  canceladoPorNome: null,
  motivoCancelamento: null,
  reservado: '4.00',
  lojaEmissaoPermitida: true,
  movimentos: [
    {
      id: 'm1',
      tipo: 'emissao',
      valor: '20.00',
      saldoApos: '20.00',
      ocorridoEm: '2026-12-01T13:00:00.000Z',
      vendaId: null,
      vendaNumero: null,
      trocaId: null,
      numeroCaixa: 2,
      lojaNome: 'Loja 1 - Centro',
      usuarioNome: 'MARIA',
    },
    {
      id: 'm2',
      tipo: 'utilizacao',
      valor: '-8.00',
      saldoApos: '12.00',
      ocorridoEm: '2026-12-02T13:00:00.000Z',
      vendaId: 'vd1',
      vendaNumero: 'L01-C02-000040',
      trocaId: null,
      numeroCaixa: 2,
      lojaNome: 'Loja 1 - Centro',
      usuarioNome: 'MARIA',
    },
  ],
  reservas: [
    {
      id: RESERVA,
      valor: '4.00',
      status: 'ativa',
      numeroCaixa: 3,
      lojaNome: 'Loja 1 - Centro',
      terminalDescricao: 'Caixa da adega',
      vendaId: 'vd2',
      pagamentoVendaId: 'pg2',
      criadaEm: '2026-12-03T13:00:00.000Z',
      expiraEm: '2026-12-03T13:10:00.000Z',
      emUsoDesde: null,
    },
  ],
  alertas: [],
};

function api(
  permissoes: string[],
  detalhe: ValeDetalhe = DETALHE,
  desconhecidos: AlertaValeDesconhecido[] = [],
) {
  return simularApi(...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: true }), ({ url, metodo }) => {
    if (url.pathname === '/api/vales/alertas') return { corpo: desconhecidos };
    if (url.pathname === '/api/vales') return { corpo: PAGINA };
    if (url.pathname === `/api/vales/${VALE}/cancelar` && metodo === 'POST')
      return {
        corpo: {
          ...detalhe,
          status: 'cancelado',
          situacao: 'cancelado',
          saldo: '0.00',
          reservado: '0.00',
          canceladoEm: '2026-12-26T15:00:00.000Z',
          canceladoPorNome: 'GERENTE',
          motivoCancelamento: 'Vale perdido pelo cliente na loja',
          reservas: detalhe.reservas.map((r) => ({ ...r, status: 'liberada' })),
        } satisfies ValeDetalhe,
      };
    if (url.pathname === `/api/vales/${VALE}/liberar-reserva` && metodo === 'POST')
      return {
        corpo: {
          ...detalhe,
          reservado: '0.00',
          reservas: detalhe.reservas.map((r) => ({ ...r, status: 'liberada' })),
        } satisfies ValeDetalhe,
      };
    if (url.pathname.startsWith('/api/vales/alertas/') && metodo === 'POST') return { status: 204 };
    if (url.pathname === `/api/vales/${VALE}`) return { corpo: detalhe };
    return undefined;
  });
}

describe('Vendas › Vales (F3-B50)', () => {
  it('o item "Vales" no menu de Vendas (vendas.ver, pronto) e as entidades vales e trocas na Auditoria', () => {
    const item = ITENS_MENU.find((i) => i.rota === '/vendas/vales');
    expect(item).toMatchObject({ rotulo: 'Vales', permissao: 'vendas.ver', pronto: true });
    expect(FORMULARIOS_AUDITORIA.vales).toEqual({ rota: '/vendas/vales', permissao: 'vendas.ver' });
    expect(FORMULARIOS_AUDITORIA.trocas).toEqual({ rota: '/vendas/trocas', permissao: 'vendas.ver' });
  });

  it('a listagem: situação, saldo em aberto no rodapé e o código no filtro; o vale desconhecido com o "Ciente"', async () => {
    const u = userEvent.setup();
    const { chamadas } = api(['vendas.ver', 'vendas.cancelar'], DETALHE, [
      {
        id: 'al1',
        tipo: 'VALE_DESCONHECIDO',
        severidade: 'aviso',
        titulo: 'Vale desconhecido usado no caixa 03',
        mensagem: null,
        lojaNome: 'Loja 1 - Centro',
        criadoEm: '2026-12-20T14:00:00.000Z',
        resolvidoEm: null,
        resolvidoPorNome: null,
        resolucao: null,
        valeId: 'x',
        valor: '5.00',
        numeroCaixa: 3,
      },
    ]);
    renderizarComSessao(<ListaVales />, '/vendas/vales');
    expect(await screen.findByText('VC010200000015')).toBeInTheDocument();
    expect(screen.getByText('VC010200000016').closest('tr')).toHaveTextContent('Vencido com saldo');
    expect(screen.getByTestId('totais-vales')).toHaveTextContent('R$ 17,00');
    const alertas = await screen.findByTestId('alertas-vendas');
    expect(alertas).toHaveTextContent('Vales ainda desconhecidos usados nos caixas (1)');
    await u.click(within(alertas).getByRole('button', { name: 'Ciente' }));
    const modal = await screen.findByRole('dialog', { name: 'Ciente do alerta' });
    await u.type(within(modal).getByRole('textbox', { name: /O que foi conferido/ }), 'Vale perdido');
    await u.click(within(modal).getByRole('button', { name: 'Ciente' }));
    await waitFor(() =>
      expect(chamadas.some((c) => c.url.pathname === '/api/vales/alertas/al1/ciente')).toBe(true),
    );
    await u.type(screen.getByRole('textbox', { name: 'Código' }), 'VC010200000015');
    await u.click(screen.getByRole('button', { name: 'Pesquisar' }));
    await waitFor(() =>
      expect(
        chamadas
          .filter((c) => c.url.pathname === '/api/vales')
          .at(-1)!
          .url.searchParams.get('codigo'),
      ).toBe('VC010200000015'),
    );
  }, 30_000);

  it('o detalhe: extrato com o saldo, conferência sem os dígitos; cancela com o motivo e libera a reserva', async () => {
    const u = userEvent.setup();
    const { chamadas } = api(['vendas.ver', 'vendas.cancelar']);
    renderizarComSessao(<DetalheVale />, `/vendas/vales/${VALE}`, 'vendas/vales/:id');
    expect(await screen.findByRole('heading', { name: 'Vale VC010200000015' })).toBeInTheDocument();
    expect(screen.getByText('Conferência (4 dígitos)').nextSibling).toHaveTextContent('Sim');
    expect(screen.getByText('R$ 4,00')).toBeInTheDocument();
    await u.click(screen.getByRole('tab', { name: 'Extrato (2)' }));
    const extrato = await screen.findByRole('table', { name: 'Extrato do vale' });
    expect(within(extrato).getByRole('link', { name: 'L01-C02-000040' })).toHaveAttribute(
      'href',
      '/vendas/vd1',
    );
    expect(extrato).toHaveTextContent('Utilização');

    await u.click(screen.getByRole('tab', { name: 'Reservas (1)' }));
    await u.click(await screen.findByRole('button', { name: 'Liberar reserva' }));
    let modal = await screen.findByRole('dialog', { name: 'Liberar a reserva do vale' });
    const liberar = within(modal).getByRole('button', { name: 'Liberar reserva' });
    await u.type(within(modal).getByRole('textbox', { name: /Motivo/ }), 'curto');
    expect(liberar).toBeDisabled();
    await u.type(within(modal).getByRole('textbox', { name: /Motivo/ }), ' não: o caixa travou');
    await u.click(liberar);
    await waitFor(() =>
      expect(chamadas.find((c) => c.url.pathname.endsWith('/liberar-reserva'))?.corpo).toEqual({
        reservaId: RESERVA,
        motivo: 'curto não: o caixa travou',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await u.click(screen.getByRole('button', { name: 'Cancelar vale' }));
    modal = await screen.findByRole('dialog', { name: 'Cancelar o vale VC010200000015' });
    await u.type(within(modal).getByRole('textbox', { name: /Motivo/ }), 'Vale perdido pelo cliente na loja');
    await u.click(within(modal).getByRole('button', { name: 'Cancelar vale' }));
    await waitFor(() =>
      expect(chamadas.find((c) => c.url.pathname.endsWith('/cancelar'))?.corpo).toEqual({
        motivo: 'Vale perdido pelo cliente na loja',
      }),
    );
    expect(await screen.findByText('Vale cancelado')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Cancelar vale' })).not.toBeInTheDocument();
  }, 30_000);

  it('sem vendas.cancelar: sem cancelar, sem liberar; o vale com saldo negativo não oferece o cancelamento', async () => {
    const u = userEvent.setup();
    api(['vendas.ver']);
    const { unmount } = renderizarComSessao(<DetalheVale />, `/vendas/vales/${VALE}`, 'vendas/vales/:id');
    expect(await screen.findByRole('heading', { name: 'Vale VC010200000015' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelar vale' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('tab', { name: 'Reservas (1)' }));
    expect(screen.queryByRole('button', { name: 'Liberar reserva' })).not.toBeInTheDocument();
    unmount();

    api(['vendas.ver', 'vendas.cancelar'], {
      ...DETALHE,
      saldo: '-6.00',
      situacao: 'saldo_negativo',
      alertas: [
        {
          id: 'al2',
          tipo: 'VALE_SALDO_NEGATIVO',
          severidade: 'critico',
          titulo: 'Vale VC010200000015 com saldo negativo',
          mensagem: null,
          lojaNome: 'Loja 1 - Centro',
          criadoEm: '2026-12-20T14:00:00.000Z',
          resolvidoEm: null,
          resolvidoPorNome: null,
          resolucao: null,
        },
      ],
    });
    renderizarComSessao(<DetalheVale />, `/vendas/vales/${VALE}`, 'vendas/vales/:id');
    expect(await screen.findByText('Vale VC010200000015 com saldo negativo')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelar vale' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ciente' })).toBeInTheDocument();
  }, 30_000);

  it('aberto pela loja do caixa que usou o vale (fora da loja de emissão): só vê e dá o "Ciente", sem cancelar nem liberar', async () => {
    const u = userEvent.setup();
    api(['vendas.ver', 'vendas.cancelar'], {
      ...DETALHE,
      lojaEmissaoPermitida: false,
      alertas: [
        {
          id: 'al3',
          tipo: 'VALE_INVALIDO_UTILIZADO',
          severidade: 'critico',
          titulo: 'Vale VC010200000015 cancelado usado no caixa 05',
          mensagem: null,
          lojaNome: 'Loja 2 - Bairro',
          criadoEm: '2026-12-20T14:00:00.000Z',
          resolvidoEm: null,
          resolvidoPorNome: null,
          resolucao: null,
        },
      ],
    });
    renderizarComSessao(<DetalheVale />, `/vendas/vales/${VALE}`, 'vendas/vales/:id');
    expect(await screen.findByText('Vale VC010200000015 cancelado usado no caixa 05')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ciente' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelar vale' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('tab', { name: 'Reservas (1)' }));
    expect(screen.queryByRole('button', { name: 'Liberar reserva' })).not.toBeInTheDocument();
  }, 30_000);

  it('com a reserva em uso no caixa: o modal do cancelamento avisa que o valor já foi gasto e que será recusado', async () => {
    const u = userEvent.setup();
    api(['vendas.ver', 'vendas.cancelar'], {
      ...DETALHE,
      reservas: DETALHE.reservas.map((r) => ({ ...r, emUsoDesde: '2026-12-03T13:05:00.000Z' })),
    });
    renderizarComSessao(<DetalheVale />, `/vendas/vales/${VALE}`, 'vendas/vales/:id');
    await u.click(await screen.findByRole('button', { name: 'Cancelar vale' }));
    const modal = await screen.findByRole('dialog', { name: 'Cancelar o vale VC010200000015' });
    expect(modal).toHaveTextContent(
      'Um caixa já gravou R$ 4,00 pagos com este vale e ainda não enviou a venda (reserva em uso)',
    );
    expect(modal).toHaveTextContent('libere a reserva na aba Reservas antes');
  }, 30_000);
});
