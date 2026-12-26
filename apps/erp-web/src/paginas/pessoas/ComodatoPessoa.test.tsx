import type { ComodatoPessoa } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { ComodatoDaPessoa } from './ComodatoPessoa';

/**
 * Os cascos em comodato na ficha da pessoa (F3-B39; F3-B50; README do ERP › decisão 121): o saldo por vasilhame, o
 * extrato com a loja, o caixa e o operador, o link da venda só com `vendas.ver`, e nada quando não há comodato.
 */

const PESSOA = '0190a000-0000-7000-8000-0000000000f1';
const LOJAS = [{ id: 'l1', codigo: 1, nome: 'Loja 1 - Centro', ativa: true, treino: false }];

const COMODATO: ComodatoPessoa = {
  saldos: [{ produtoId: 'p1', produtoCodigo: 30, produtoNome: 'CASCO 600 ML', quantidade: '2.000' }],
  movimentos: [
    {
      id: 'm1',
      ocorridoEm: '2026-12-20T14:00:00.000Z',
      tipo: 'emprestimo',
      produtoNome: 'CASCO 600 ML',
      quantidade: '2.000',
      lojaNome: 'Loja 1 - Centro',
      documentoTipo: 'venda',
      vendaId: 'vd1',
      vendaNumero: 'L01-C02-000040',
      numeroCaixa: 2,
      operadorNome: 'MARIA',
    },
  ],
};

function api(permissoes: string[], comodato: ComodatoPessoa | null = COMODATO) {
  return simularApi(...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: true }), ({ url }) => {
    if (url.pathname === `/api/pessoas/${PESSOA}/comodato`)
      return comodato ? { corpo: comodato } : { status: 500, corpo: { mensagem: 'Erro' } };
    return undefined;
  });
}

describe('ComodatoDaPessoa (F3-B50)', () => {
  it('o saldo e o extrato, com o link da venda para quem tem vendas.ver', async () => {
    api(['pessoas.ver', 'vendas.ver']);
    renderizarComSessao(<ComodatoDaPessoa pessoaId={PESSOA} />);
    const bloco = await screen.findByTestId('comodato-pessoa');
    const saldo = within(bloco).getByRole('table', { name: 'Cascos em comodato' });
    expect(saldo).toHaveTextContent('30 - CASCO 600 ML');
    expect(saldo).toHaveTextContent('2');
    const extrato = within(bloco).getByRole('table', { name: 'Extrato do comodato' });
    expect(extrato).toHaveTextContent('Empréstimo na venda');
    expect(extrato).toHaveTextContent('Loja 1 - Centro · Cx 02 · MARIA');
    expect(within(extrato).getByRole('link', { name: 'L01-C02-000040' })).toHaveAttribute(
      'href',
      '/vendas/vd1',
    );
  }, 30_000);

  it('sem vendas.ver: o número da venda sem o link', async () => {
    api(['pessoas.ver']);
    renderizarComSessao(<ComodatoDaPessoa pessoaId={PESSOA} />);
    const bloco = await screen.findByTestId('comodato-pessoa');
    expect(within(bloco).queryByRole('link')).not.toBeInTheDocument();
    expect(bloco).toHaveTextContent('L01-C02-000040');
  }, 30_000);

  it('sem comodato nenhum: o bloco não aparece', async () => {
    const { chamadas } = api(['pessoas.ver'], { saldos: [], movimentos: [] });
    renderizarComSessao(
      <>
        <ComodatoDaPessoa pessoaId={PESSOA} />
        <p>ficha da pessoa</p>
      </>,
    );
    expect(await screen.findByText('ficha da pessoa')).toBeInTheDocument();
    await waitFor(() => expect(chamadas.some((c) => c.url.pathname.endsWith('/comodato'))).toBe(true));
    // Lido o comodato vazio, o esqueleto do carregamento some e nada entra no lugar.
    await waitFor(() => expect(document.querySelector('.mantine-Skeleton-root')).toBeNull());
    expect(screen.queryByTestId('comodato-pessoa')).not.toBeInTheDocument();
  }, 30_000);
});
