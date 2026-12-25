/**
 * Promoções (F3-B34; ERP 8.8): a listagem com os filtros e o aviso das lojas com a chave desligada, o corpo gravado por
 * tipo, os erros do contrato no campo certo, a ida e volta do registro, os motivos de "somente leitura" (preço travado,
 * loja fora do acesso) e as promoções vigentes no produto.
 */
import type { OpcoesPromocao, PromocaoDetalhe, PromocaoDoProduto } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { FormularioPromocao, ListaPromocoes, PromocoesDoProduto } from './Promocoes';

const LOJA1 = '0190a000-0000-7000-8000-0000000000f1';
const LOJA2 = '0190a000-0000-7000-8000-0000000000f2';
const PIX = '0190a000-0000-7000-8000-0000000000a1';
const VALE = '0190a000-0000-7000-8000-0000000000a2';
const CATEGORIA = '0190a000-0000-7000-8000-0000000000b1';
const PRODUTO = '0190a000-0000-7000-8000-0000000000c1';
const ID = '0190a000-0000-7000-8000-0000000000d1';
const TODAS = ['promocoes.ver', 'promocoes.criar', 'promocoes.editar', 'promocoes.excluir', 'categorias.ver'];

const OPCOES: OpcoesPromocao = {
  formas: [
    { id: PIX, descricao: 'PIX', ativa: true, noCaixa: true },
    { id: LOJA2, descricao: 'CHEQUE', ativa: false, noCaixa: true },
    { id: VALE, descricao: 'VALE', ativa: true, noCaixa: false },
  ],
  lojasDesligadas: [],
  alteraPreco: true,
};

const PROMOCAO: PromocaoDetalhe = {
  id: ID,
  nome: 'Atacadinho',
  tipo: 'desconto_pct_item',
  resumo: 'A partir de 6: 10%; de 12: 12,5%',
  situacao: 'vigente',
  inicio: null,
  fim: null,
  diasSemana: [5],
  horaInicio: '17:00',
  horaFim: '19:00',
  lojas: [{ id: LOJA1, nome: 'Loja 1' }],
  outrasLojas: 0,
  prioridade: 2,
  acumulativa: false,
  ativo: true,
  versao: 9,
  criadoEm: '2026-12-01T12:00:00Z',
  atualizadoEm: '2026-12-01T12:00:00Z',
  atualizadoPorNome: 'MARIA',
  parametros: {
    faixas: [
      { qtd: '6.000', pct: '10.0000' },
      { qtd: '12.000', pct: '12.5000' },
    ],
  },
  itens: [
    {
      produtoId: null,
      categoriaId: CATEGORIA,
      produto: null,
      nome: 'BEBIDAS > CERVEJA',
      excluido: false,
      quantidade: '1.000',
      papel: 'gatilho',
    },
  ],
};

afterEach(() => vi.unstubAllGlobals());

function api({
  permissoes = TODAS,
  opcoes = {},
  promocao = PROMOCAO,
  doProduto = [],
}: {
  permissoes?: string[];
  opcoes?: Partial<OpcoesPromocao>;
  promocao?: PromocaoDetalhe;
  doProduto?: PromocaoDoProduto[];
} = {}) {
  return simularApi(
    ...rotasSessao({
      permissoes,
      lojas: [
        { id: LOJA1, codigo: 1, nome: 'Loja 1', ativa: true, estoqueId: null },
        { id: LOJA2, codigo: 2, nome: 'Loja 2', ativa: true, estoqueId: null },
      ],
    }),
    ({ url }) => (url.pathname === '/api/promocoes/opcoes' ? { corpo: { ...OPCOES, ...opcoes } } : undefined),
    ({ url }) =>
      url.pathname === '/api/categorias/arvore'
        ? { corpo: [{ id: CATEGORIA, nome: 'CERVEJA', caminhoNomes: 'BEBIDAS > CERVEJA' }] }
        : undefined,
    ({ url }) => (url.pathname === `/api/promocoes/do-produto/${PRODUTO}` ? { corpo: doProduto } : undefined),
    ({ url, metodo }) =>
      url.pathname === `/api/promocoes/${ID}` && metodo !== 'DELETE' ? { corpo: promocao } : undefined,
    ({ url, metodo }) =>
      url.pathname === '/api/promocoes'
        ? metodo === 'POST'
          ? { status: 201, corpo: promocao }
          : { corpo: { itens: [promocao], total: 1, pagina: 1, tamanho: 20 } }
        : undefined,
  );
}

const gravado = (chamadas: ReturnType<typeof api>['chamadas'], metodo: string) =>
  chamadas.find((c) => c.metodo === metodo && c.url.pathname.startsWith('/api/promocoes'))?.corpo;

async function escolher(u: ReturnType<typeof userEvent.setup>, campo: HTMLElement, opcao: string) {
  await u.click(campo);
  await u.click(await screen.findByRole('option', { name: opcao, hidden: true }));
}

const novo = () => renderizarComSessao(<FormularioPromocao />, '/produtos/promocoes/novo');
const abrir = () =>
  renderizarComSessao(<FormularioPromocao />, `/produtos/promocoes/${ID}`, '/produtos/promocoes/:id');

describe('<ListaPromocoes> (ERP 8.8)', () => {
  it('mostra a regra, a situação, quando e onde vale, e avisa as lojas com a chave desligada', async () => {
    const { chamadas } = api({ opcoes: { lojasDesligadas: [{ id: LOJA2, nome: 'Loja 2' }] } });
    renderizarComSessao(<ListaPromocoes />, '/produtos/promocoes?situacao=vigentes');
    // A tabela e o cartão do celular mostram a mesma linha.
    const links = await screen.findAllByRole('link', { name: 'Atacadinho' });
    const linha = links.map((l) => l.closest('tr')).find(Boolean)!;
    expect(linha).toHaveTextContent('Desconto % no item');
    expect(linha).toHaveTextContent('A partir de 6: 10%; de 12: 12,5%');
    expect(linha).toHaveTextContent('Vigente');
    expect(linha).toHaveTextContent('Sex · 17:00–19:00');
    expect(linha).toHaveTextContent('Loja 1');
    expect(await screen.findByTestId('aviso-promocoes-desligadas')).toHaveTextContent('Loja 2');
    const busca = chamadas.find((c) => c.url.pathname === '/api/promocoes')!;
    expect(busca.url.searchParams.get('situacao')).toBe('vigentes');
  });
});

describe('<FormularioPromocao> (ERP 8.8)', () => {
  it('novo leve e pague por categoria: o corpo com os parâmetros do tipo e todas as lojas', async () => {
    const u = userEvent.setup();
    const { chamadas } = api();
    novo();
    await u.type(await screen.findByRole('textbox', { name: /^Nome/ }), 'Leve 4');
    await u.clear(screen.getByRole('textbox', { name: /^Leve/ }));
    await u.type(screen.getByRole('textbox', { name: /^Leve/ }), '4');
    await u.click(screen.getByRole('button', { name: 'Adicionar categoria' }));
    await escolher(u, screen.getByRole('combobox', { name: 'Categoria do item 1' }), 'BEBIDAS > CERVEJA');
    await u.click(screen.getByRole('button', { name: /^Salvar/ }));
    await waitFor(() => expect(gravado(chamadas, 'POST')).toBeDefined());
    expect(gravado(chamadas, 'POST')).toMatchObject({
      nome: 'Leve 4',
      tipo: 'leve_pague',
      parametros: { leve: '4', pague: '2' },
      lojas: null,
      itens: [{ produtoId: null, categoriaId: CATEGORIA }],
    });
  });

  it('por forma de pagamento: a forma ativa, a vírgula no percentual e nenhum item (a venda inteira)', async () => {
    const u = userEvent.setup();
    const { chamadas } = api();
    novo();
    await u.type(await screen.findByRole('textbox', { name: /^Nome/ }), 'PIX');
    await escolher(u, screen.getByRole('combobox', { name: /^Tipo/ }), 'Desconto por forma de pagamento');
    expect(screen.getByText(/Sem nenhum item, vale para a venda inteira/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /^Salvar/ }));
    // Sem a forma e sem o percentual: os erros ficam nos campos e nada vai à API.
    expect(await screen.findByText('Escolha a forma de pagamento')).toBeInTheDocument();
    expect(gravado(chamadas, 'POST')).toBeUndefined();
    const forma = screen.getByRole('combobox', { name: /^Forma de pagamento/ });
    await u.click(forma);
    expect(screen.queryByRole('option', { name: /CHEQUE/, hidden: true })).toBeNull();
    await u.click(await screen.findByRole('option', { name: 'PIX', hidden: true }));
    await u.type(screen.getByRole('textbox', { name: /^Desconto/ }), '2,5');
    await u.click(screen.getByRole('button', { name: /^Salvar/ }));
    await waitFor(() => expect(gravado(chamadas, 'POST')).toBeDefined());
    expect(gravado(chamadas, 'POST')).toMatchObject({
      parametros: { forma_pagamento_id: PIX, pct: '2,5' },
      itens: [],
    });
  });

  it('os erros caem no campo: sem item, paga mais do que leva, item sem produto e nenhuma loja', async () => {
    const u = userEvent.setup();
    const { chamadas } = api();
    novo();
    await u.type(await screen.findByRole('textbox', { name: /^Nome/ }), 'X');
    await u.click(screen.getByRole('button', { name: /^Salvar/ }));
    expect(await screen.findByText('Informe ao menos um produto ou categoria')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Adicionar categoria' }));
    await u.click(screen.getByRole('button', { name: /^Salvar/ }));
    expect(
      await within(screen.getByTestId('item-promocao-0')).findByText(/Informe o produto ou a categoria/),
    ).toBeInTheDocument();
    await u.click(screen.getByRole('switch', { name: /^Todas as lojas/ }));
    await u.type(screen.getByRole('textbox', { name: /^Pague/ }), '2');
    await u.click(screen.getByRole('button', { name: /^Salvar/ }));
    expect(await screen.findByText('Paga menos do que leva')).toBeInTheDocument();
    expect(screen.getByText(/Escolha ao menos uma loja/)).toBeInTheDocument();
    expect(gravado(chamadas, 'POST')).toBeUndefined();
  });

  it('abre a gravada e salva de volta o mesmo conteúdo, com a versão', async () => {
    const u = userEvent.setup();
    const { chamadas } = api();
    abrir();
    const faixa = await screen.findByTestId('faixa-promocao-1');
    expect(within(faixa).getByRole('textbox', { name: 'A partir de' })).toHaveValue('12');
    expect(within(faixa).getByRole('textbox', { name: 'Desconto da faixa' })).toHaveValue('12,5');
    await u.type(screen.getByRole('textbox', { name: /^Nome/ }), ' 2');
    await u.click(screen.getByRole('button', { name: /^Salvar/ }));
    await waitFor(() => expect(gravado(chamadas, 'PUT')).toBeDefined());
    expect(gravado(chamadas, 'PUT')).toEqual({
      nome: 'Atacadinho 2',
      tipo: 'desconto_pct_item',
      parametros: {
        faixas: [
          { qtd: '6', pct: '10' },
          { qtd: '12', pct: '12,5' },
        ],
      },
      inicio: null,
      fim: null,
      diasSemana: [5],
      horaInicio: '17:00',
      horaFim: '19:00',
      lojas: [LOJA1],
      prioridade: '2',
      acumulativa: false,
      ativo: true,
      itens: [{ produtoId: null, categoriaId: CATEGORIA }],
      versao: 9,
    });
  });

  it('a forma gravada que saiu do caixa aparece marcada no campo, e nenhuma outra fora dele é oferecida', async () => {
    const u = userEvent.setup();
    api({
      promocao: {
        ...PROMOCAO,
        tipo: 'forma_pagamento',
        itens: [],
        parametros: { forma_pagamento_id: VALE, pct: '5.0000' },
      },
    });
    abrir();
    const forma = await screen.findByRole('combobox', { name: /^Forma de pagamento/ });
    await waitFor(() => expect(forma).toHaveValue('VALE (fora do caixa)'));
    await u.click(forma);
    await escolher(u, forma, 'PIX');
    expect(forma).toHaveValue('PIX');
    await u.click(forma);
    expect(screen.queryByRole('option', { name: /VALE|CHEQUE/, hidden: true })).toBeNull();
  });

  it('com o preço travado, a tela só consulta e diz por quê', async () => {
    api({ opcoes: { alteraPreco: false } });
    abrir();
    expect(await screen.findByText(/exige “Produtos: Alterar preço”/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Salvar/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Excluir/ })).toBeNull();
  });

  it('a promoção que também vale em loja fora do acesso só consulta', async () => {
    api({ promocao: { ...PROMOCAO, outrasLojas: 1 } });
    abrir();
    expect(await screen.findByText(/lojas fora do seu acesso/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Salvar/ })).toBeNull();
  });
});

describe('<PromocoesDoProduto> (ERP 8.8)', () => {
  it('lista as vigentes com o motivo; sem promocoes.ver nada é pedido à API', async () => {
    const doProduto: PromocaoDoProduto[] = [
      { ...PROMOCAO, alcance: 'categoria', categoriaNome: 'BEBIDAS > CERVEJA' },
    ];
    api({ doProduto });
    const tela = renderizarComSessao(<PromocoesDoProduto produtoId={PRODUTO} />);
    const bloco = await screen.findByTestId('promocoes-do-produto');
    expect(within(bloco).getByRole('link', { name: 'Atacadinho' })).toHaveAttribute(
      'href',
      `/produtos/promocoes/${ID}`,
    );
    expect(bloco).toHaveTextContent('pela categoria BEBIDAS > CERVEJA');
    tela.unmount();

    const { chamadas } = api({ doProduto, permissoes: ['produtos.ver'] });
    renderizarComSessao(<PromocoesDoProduto produtoId={PRODUTO} />);
    await waitFor(() => expect(chamadas.some((c) => c.url.pathname === '/api/auth/eu')).toBe(true));
    expect(chamadas.some((c) => c.url.pathname.startsWith('/api/promocoes'))).toBe(false);
  });
});
