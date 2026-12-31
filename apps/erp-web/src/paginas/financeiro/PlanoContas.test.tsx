/**
 * Financeiro › Plano de contas (ERP 14.8; F4-B4; README do ERP › decisão 138): criar "Despesas › Fixas › Contador"
 * pelo menu de contexto (o código fica para a API dar pela posição) e restringir a uma loja no painel; o seletor de
 * loja filtra a árvore (as sem restrição valem em todas); a conta usada numa forma e a do sistema não oferecem
 * Excluir; a com lançamento avisa e trava o código; arrastar para outra raiz recusa sem chamar a API, e arrastar
 * dentro da mesma raiz pede a confirmação (o código refeito) antes do mover; o link da Auditoria abre o painel; sem
 * `plano_contas.editar` não há menu nem arrastar.
 */
import type { PlanoContasNo } from '@genesis/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { PlanoContas } from './PlanoContas';

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-${n.toString().padStart(12, '0')}`;
const LOJA_1 = '01928f3a-0000-7000-8000-0000000000b1';
const LOJA_2 = '01928f3a-0000-7000-8000-0000000000b2';
const LOJAS = [
  { id: LOJA_1, codigo: 1, nome: 'Loja Centro', ativa: true },
  { id: LOJA_2, codigo: 2, nome: 'Loja Bairro', ativa: true },
];

const conta = (
  n: number,
  codigo: string,
  nome: string,
  pai: number | null,
  extra: Partial<PlanoContasNo> = {},
): PlanoContasNo => ({
  id: id(n),
  codigo,
  nome,
  tipo: codigo.startsWith('1') ? 'receita' : codigo.startsWith('2') ? 'despesa' : 'passivo',
  natureza: 'analitica',
  paiId: pai === null ? null : id(pai),
  nivel: codigo.split('.').length,
  ordem: Number(codigo.split('.').at(-1)) * 10,
  ativo: true,
  chaveSistema: null,
  lojaIds: [],
  comLancamento: false,
  emUso: false,
  versao: 1,
  ...extra,
});

const sintetica = { natureza: 'sintetica' as const };
const PLANO = [
  conta(1, '1', 'Receitas', null, { ...sintetica, chaveSistema: 'receitas' }),
  conta(2, '1.01', 'Vendas', 1, sintetica),
  conta(3, '1.01.001', 'Vendas PDV', 2, { chaveSistema: 'vendas_pdv', emUso: true }),
  conta(10, '2', 'Despesas', null, { ...sintetica, chaveSistema: 'despesas' }),
  conta(11, '2.02', 'Fixas', 10, sintetica),
  conta(12, '2.02.001', 'Aluguel', 11, { comLancamento: true, lojaIds: [LOJA_2] }),
  conta(13, '2.03', 'Despesas variáveis', 10, sintetica),
  conta(14, '2.03.006', 'Avarias e perdas', 13, { chaveSistema: 'avarias_perdas', emUso: true }),
  conta(15, '2.03.008', 'Brindes', 13, { emUso: true }),
  conta(16, '2.03.009', 'Lanches', 13),
  conta(20, '3', 'Valores a repassar', null, { ...sintetica, chaveSistema: 'valores_a_repassar' }),
];

/** Um `dataTransfer` mínimo (o jsdom não tem). */
const transferencia = () => {
  const dados = new Map<string, string>();
  return {
    setData: (t: string, v: string) => dados.set(t, v),
    getData: (t: string) => dados.get(t) ?? '',
    effectAllowed: 'all',
    dropEffect: 'none',
    files: [],
    types: [],
  };
};

function arrastar(de: string, para: string) {
  const dt = transferencia();
  fireEvent.dragStart(screen.getByTestId(`conta-${de}`), { dataTransfer: dt });
  const el = screen.getByTestId(`conta-${para}`);
  fireEvent.dragOver(el, { dataTransfer: dt });
  fireEvent.drop(el, { dataTransfer: dt });
}

const TODAS = ['plano_contas.ver', 'plano_contas.editar'];

function montar(permissoes = TODAS, url = '/financeiro/plano-contas', plano = PLANO) {
  const api = simularApi(
    ...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: true }),
    ({ url: u, metodo }) =>
      metodo === 'GET' && u.pathname === '/api/planos-contas' ? { corpo: plano } : undefined,
    ({ url: u, metodo, corpo }) =>
      metodo === 'POST' && u.pathname === '/api/planos-contas'
        ? { status: 201, corpo: conta(30, '2.02.002', 'Contador', 11, corpo as Partial<PlanoContasNo>) }
        : undefined,
    ({ url: u, metodo }) =>
      metodo === 'POST' && u.pathname.endsWith('/mover')
        ? { corpo: { ...PLANO.find((c) => u.pathname.includes(c.id))!, versao: 2 } }
        : undefined,
    ({ url: u, metodo }) =>
      metodo === 'DELETE' && u.pathname.startsWith('/api/planos-contas/') ? { status: 204 } : undefined,
  );
  renderizarComSessao(<PlanoContas />, url, '/financeiro/plano-contas/:id?');
  return api;
}

/** Expande os nós pelo nome (o botão de expandir da linha). */
async function expandir(u: ReturnType<typeof userEvent.setup>, ...nomes: string[]) {
  for (const nome of nomes)
    await u.click(
      within(await screen.findByTestId(`conta-${nome}`)).getByRole('button', { name: 'Expandir' }),
    );
}

describe('<PlanoContas> (F4-B4)', () => {
  it('pronto: "Despesas › Fixas › Contador" pelo menu de contexto, restrita a uma loja', async () => {
    const u = userEvent.setup();
    const { chamadas } = montar();
    await expandir(u, 'Despesas');
    await u.click(within(screen.getByTestId('conta-Fixas')).getByRole('button', { name: 'Ações de Fixas' }));
    await u.click(await screen.findByRole('menuitem', { name: 'Adicionar subconta' }));
    const painel = await screen.findByTestId('painel-conta');
    expect(within(painel).getByText('Dentro de: 2.02 Fixas')).toBeInTheDocument();
    expect(within(painel).getByRole('textbox', { name: 'Código' })).toHaveValue('');
    await u.type(within(painel).getByRole('textbox', { name: /Nome/ }), 'Contador');
    const lojas = within(painel).getByPlaceholderText('Todas as lojas');
    await u.click(lojas);
    // A lista do campo Lojas (o seletor do filtro também tem as lojas, fechado).
    const opcoes = await waitFor(() => document.getElementById(lojas.getAttribute('aria-controls')!)!);
    await u.click(within(opcoes).getByRole('option', { name: '1 - Loja Centro', hidden: true }));
    await u.click(within(painel).getByRole('button', { name: 'Gravar' }));
    await waitFor(() =>
      expect(
        chamadas.find((c) => c.metodo === 'POST' && c.url.pathname === '/api/planos-contas')?.corpo,
      ).toEqual({
        codigo: null,
        nome: 'Contador',
        natureza: 'analitica',
        ativo: true,
        lojaIds: [LOJA_1],
        paiId: id(11),
      }),
    );
  }, 30_000);

  it('o seletor de loja mostra só as contas que valem nela (e os ancestrais)', async () => {
    const u = userEvent.setup();
    montar();
    await expandir(u, 'Despesas', 'Fixas');
    expect(screen.getByTestId('conta-Aluguel')).toBeInTheDocument();
    await u.click(screen.getByRole('combobox', { name: 'Loja' }));
    await u.click(await screen.findByRole('option', { name: '1 - Loja Centro', hidden: true }));
    // O Aluguel vale só na Loja Bairro; as sem restrição continuam.
    expect(screen.queryByTestId('conta-Aluguel')).not.toBeInTheDocument();
    expect(screen.getByTestId('conta-Lanches')).toBeInTheDocument();
    // Filtrada, não se arrasta.
    expect(screen.getByTestId('conta-Lanches').getAttribute('draggable')).toBe('false');
  }, 30_000);

  it('a conta usada numa forma e a do sistema não oferecem Excluir; a livre exclui', async () => {
    const u = userEvent.setup();
    const { chamadas } = montar();
    await expandir(u, 'Despesas', 'Despesas variáveis');
    for (const nome of ['Avarias e perdas', 'Brindes']) {
      await u.click(
        within(screen.getByTestId(`conta-${nome}`)).getByRole('button', { name: `Ações de ${nome}` }),
      );
      expect(await screen.findByRole('menuitem', { name: 'Excluir', hidden: true })).toBeDisabled();
      await u.keyboard('{Escape}');
      // O menu anterior tem de sumir antes do próximo: sob carga, o item dele ainda está na tela e seria o achado.
      await waitFor(() => expect(screen.queryAllByRole('menuitem', { hidden: true })).toHaveLength(0));
    }
    await u.click(
      within(screen.getByTestId('conta-Lanches')).getByRole('button', { name: 'Ações de Lanches' }),
    );
    const excluir = await screen.findByRole('menuitem', { name: 'Excluir', hidden: true });
    expect(excluir).toBeEnabled();
    await u.click(excluir);
    await u.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Excluir' }));
    await waitFor(() =>
      expect(
        chamadas.some((c) => c.metodo === 'DELETE' && c.url.pathname === `/api/planos-contas/${id(16)}`),
      ).toBe(true),
    );
  }, 30_000);

  it('a conta com lançamento avisa e não muda o código; o link da Auditoria abre o painel', async () => {
    montar(TODAS, `/financeiro/plano-contas/${id(12)}`);
    const painel = await screen.findByTestId('painel-conta');
    expect(within(painel).getByText('Editar: 2.02.001 Aluguel')).toBeInTheDocument();
    expect(within(painel).getByTestId('conta-com-lancamento')).toBeInTheDocument();
    expect(within(painel).getByRole('textbox', { name: 'Código' })).toBeDisabled();
  }, 30_000);

  it('arrastar para outra raiz recusa sem a API; na mesma raiz confirma e move', async () => {
    const u = userEvent.setup();
    const { chamadas } = montar();
    await expandir(u, 'Receitas', 'Despesas', 'Despesas variáveis');
    arrastar('Lanches', 'Vendas');
    expect(await screen.findByText(/não troca de raiz/)).toBeInTheDocument();
    expect(chamadas.some((c) => c.url.pathname.endsWith('/mover'))).toBe(false);

    arrastar('Lanches', 'Fixas');
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText(/sem lançamento é refeito pela posição nova/)).toBeInTheDocument();
    await u.click(within(dialogo).getByRole('button', { name: 'Mover' }));
    await waitFor(() =>
      expect(chamadas.find((c) => c.url.pathname === `/api/planos-contas/${id(16)}/mover`)?.corpo).toEqual({
        versao: 1,
        paiId: id(11),
        ordem: 20,
      }),
    );
  }, 30_000);

  it('a raiz solta antes de outra raiz recusa sem a API (não manda o reordenar com o pai nulo)', async () => {
    const { chamadas } = montar();
    await screen.findByTestId('conta-Despesas');
    const dt = transferencia();
    fireEvent.dragStart(screen.getByTestId('conta-Despesas'), { dataTransfer: dt });
    const faixa = await screen.findByTestId('soltar-antes-Receitas');
    fireEvent.dragOver(faixa, { dataTransfer: dt });
    fireEvent.drop(faixa, { dataTransfer: dt });
    expect(await screen.findByText(/raízes do plano de contas são fixas/)).toBeInTheDocument();
    // Nem o reordenar nem o mover.
    expect(
      chamadas.some((c) => c.metodo === 'POST' && c.url.pathname.startsWith('/api/planos-contas/')),
    ).toBe(false);
  }, 30_000);

  it('sem plano_contas.editar: sem menu e sem arrastar', async () => {
    const u = userEvent.setup();
    montar(['plano_contas.ver']);
    await expandir(u, 'Despesas');
    const linha = screen.getByTestId('conta-Fixas');
    expect(linha.getAttribute('draggable')).toBe('false');
    expect(within(linha).queryByRole('button', { name: 'Ações de Fixas' })).not.toBeInTheDocument();
  }, 30_000);
});
