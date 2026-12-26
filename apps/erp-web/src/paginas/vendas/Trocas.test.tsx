import type { TrocaDetalhe } from '@genesis/shared';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { DetalheTroca } from './Trocas';

/**
 * A página da troca (`/vendas/trocas/:id`; F3-B50; README do ERP › decisão 121), o destino do link da Auditoria e do
 * extrato do vale: o cabeçalho, os itens com o destino, o vale, a venda de origem e o alerta com o "Ciente".
 */

const TROCA = '0190a000-0000-7000-8000-0000000000e1';
const LOJAS = [{ id: 'l1', codigo: 1, nome: 'Loja 1 - Centro', ativa: true, treino: false }];

const DETALHE: TrocaDetalhe = {
  id: TROCA,
  codigo: 7,
  origem: 'pdv',
  status: 'registrada',
  lojaId: 'l1',
  lojaNome: 'Loja 1 - Centro',
  numeroCaixa: 2,
  ocorridaEm: '2026-12-20T14:00:00.000Z',
  vendaOrigemId: 'vd1',
  vendaOrigemNumero: 'L01-C02-000040',
  semVendaOrigem: false,
  vendaNovaId: null,
  vendaNovaNumero: null,
  clienteId: null,
  clienteNome: 'CLIENTE DA TROCA',
  operadorNome: 'MARIA',
  autorizadoPorNome: 'GERENTE',
  motivo: 'Produto com defeito',
  resolucao: 'vale_troca',
  valorTotal: '10.00',
  valeId: 'va1',
  valeCodigo: 'VC010200000015',
  canceladaEm: null,
  motivoCancelamento: null,
  itens: [
    {
      id: 'it1',
      sequencia: 1,
      produtoId: 'p1',
      produtoCodigo: 15,
      produtoNome: 'CERVEJA LATA',
      quantidade: '2.000',
      valorUnitario: '5.00',
      valorTotal: '10.00',
      destino: 'avaria',
      motivo: 'Lata amassada',
    },
  ],
  alertas: [
    {
      id: 'al1',
      tipo: 'TROCA_ACIMA_DO_VENDIDO',
      severidade: 'aviso',
      titulo: 'Troca acima do vendido',
      mensagem: null,
      lojaNome: 'Loja 1 - Centro',
      criadoEm: '2026-12-20T14:00:00.000Z',
      resolvidoEm: null,
      resolvidoPorNome: null,
      resolucao: null,
    },
  ],
};

function api(permissoes: string[], troca: TrocaDetalhe | null = DETALHE) {
  return simularApi(...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: true }), ({ url }) => {
    if (url.pathname === `/api/vendas/trocas/${TROCA}`)
      return troca
        ? { corpo: troca }
        : { status: 404, corpo: { codigo: 'NAO_ENCONTRADO', mensagem: 'Troca não encontrada.' } };
    if (url.pathname.startsWith('/api/auditoria')) return { corpo: { itens: [], total: 0 } };
    return undefined;
  });
}

describe('DetalheTroca (F3-B50)', () => {
  it('mostra a troca com os itens, o destino, o vale, a venda de origem e o alerta com o "Ciente"', async () => {
    api(['vendas.ver', 'vendas.cancelar']);
    renderizarComSessao(<DetalheTroca />, `/vendas/trocas/${TROCA}`, 'vendas/trocas/:id');
    expect(await screen.findByRole('heading', { name: 'Troca 7' })).toBeInTheDocument();
    const cartao = screen.getByTestId('troca');
    expect(cartao).toHaveTextContent('Vale-troca: R$ 10,00');
    expect(within(cartao).getByRole('link', { name: 'VC010200000015' })).toHaveAttribute(
      'href',
      '/vendas/vales/va1',
    );
    expect(within(cartao).getByRole('link', { name: 'L01-C02-000040' })).toHaveAttribute(
      'href',
      '/vendas/vd1',
    );
    expect(cartao).toHaveTextContent('autorizado por GERENTE');
    const itens = within(cartao).getByRole('table', { name: 'Itens da troca 7' });
    expect(itens).toHaveTextContent('15 - CERVEJA LATA');
    expect(itens).toHaveTextContent('Lata amassada');
    expect(itens).toHaveTextContent('Avaria');
    expect(screen.getByRole('link', { name: /Venda L01-C02-000040/ })).toHaveAttribute('href', '/vendas/vd1');
    expect(within(cartao).getAllByText('Troca acima do vendido').length).toBeGreaterThan(0);
    expect(within(cartao).getByRole('button', { name: 'Ciente' })).toBeInTheDocument();
  }, 30_000);

  it('a troca que não existe (ou de loja não permitida): a mensagem da API', async () => {
    api(['vendas.ver'], null);
    renderizarComSessao(<DetalheTroca />, `/vendas/trocas/${TROCA}`, 'vendas/trocas/:id');
    expect(await screen.findByText('Troca não encontrada.')).toBeInTheDocument();
  }, 30_000);
});
