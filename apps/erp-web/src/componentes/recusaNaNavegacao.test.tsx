import { act, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ErroRequisicao } from '../api/http';
import { renderizarRotas } from '../teste/utilidades';
import { estadoComRecusa, useRecusaDaNavegacao } from './recusaNaNavegacao';

const RECUSA = new ErroRequisicao(422, {
  codigo: 'REGRA_NEGOCIO',
  mensagem: 'Saldo insuficiente na origem.',
  campos: { 'itens.0.quantidade': ['Saldo insuficiente'] },
});

/** A tela do documento gravado: trata a recusa quando "carregou" (o botão faz o papel do registro no formulário). */
function Tela({ tratar }: { tratar: (e: Error) => void }) {
  const [pronto, setPronto] = useState(false);
  useRecusaDaNavegacao(pronto, tratar);
  return <button onClick={() => setPronto(true)}>carregar</button>;
}

/** A tela do novo: leva a recusa para a do gravado, como o "Salvar e enviar". */
function Novo({ erro }: { erro: unknown }) {
  const navigate = useNavigate();
  return (
    <button onClick={() => navigate('/doc/1', { replace: true, state: estadoComRecusa(erro) })}>
      gravar
    </button>
  );
}

describe('a recusa da ação no state da navegação (decisão 148)', () => {
  it('a tela nova trata o erro refeito uma vez, quando pronta, e a recusa sai do histórico', async () => {
    const tratar = vi.fn();
    const { router } = renderizarRotas(
      [
        { path: '/doc/novo', element: <Novo erro={RECUSA} /> },
        // Outra árvore no `/:id` (como o `ExigeIdValido` do `cadastro()`): a troca monta a tela de novo.
        {
          path: '/doc/:id',
          element: (
            <section>
              <Tela tratar={tratar} />
            </section>
          ),
        },
      ],
      '/doc/novo',
    );
    act(() => screen.getByRole('button', { name: 'gravar' }).click());
    await screen.findByRole('button', { name: 'carregar' });
    await waitFor(() => expect(router.state.location.state).toBeNull());
    // Antes de pronta, nada; pronta, uma vez só, com a classe do erro de volta (o `instanceof` das telas funciona).
    expect(tratar).not.toHaveBeenCalled();
    act(() => screen.getByRole('button', { name: 'carregar' }).click());
    await waitFor(() => expect(tratar).toHaveBeenCalledTimes(1));
    const e = tratar.mock.calls[0]![0] as ErroRequisicao;
    expect(e).toBeInstanceOf(ErroRequisicao);
    expect(e.status).toBe(422);
    expect(e.message).toBe('Saldo insuficiente na origem.');
    expect(e.campos).toEqual({ 'itens.0.quantidade': ['Saldo insuficiente'] });
    // Recarregar a rota sem o `state` não trata de novo.
    await act(() => router.navigate('/doc/1', { replace: true }));
    expect(tratar).toHaveBeenCalledTimes(1);
  });

  it('a mesma instância montada na troca de rota também recebe a recusa; o erro sem classe vira Error', async () => {
    const tratar = vi.fn();
    function Ambas() {
      const navigate = useNavigate();
      return (
        <>
          <Tela tratar={tratar} />
          <button
            onClick={() =>
              navigate('/doc/1', { replace: true, state: estadoComRecusa(new TypeError('sem rede')) })
            }
          >
            gravar
          </button>
        </>
      );
    }
    const { router } = renderizarRotas(
      [
        { path: '/doc/novo', element: <Ambas /> },
        { path: '/doc/:id', element: <Ambas /> },
      ],
      '/doc/novo',
    );
    act(() => screen.getByRole('button', { name: 'carregar' }).click());
    act(() => screen.getByRole('button', { name: 'gravar' }).click());
    await waitFor(() => expect(tratar).toHaveBeenCalledTimes(1));
    const e = tratar.mock.calls[0]![0] as Error;
    expect(e).not.toBeInstanceOf(ErroRequisicao);
    expect(e.message).toBe('sem rede');
    await waitFor(() => expect(router.state.location.state).toBeNull());
    expect(tratar).toHaveBeenCalledTimes(1);
  });
});
