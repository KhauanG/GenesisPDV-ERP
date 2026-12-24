import type { LinhaAuditoria, RespostaAuditoria } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Historico } from '../../componentes/FormularioEntidade';
import { ITENS_MENU, podeAcessar } from '../../menu';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { Auditoria } from './Auditoria';

// Data fixa: o "hoje" do período padrão (no fuso de Brasília).
vi.mock('@genesis/shared', async (original) => ({
  ...(await original<typeof import('@genesis/shared')>()),
  hojeNoFuso: () => '2026-12-02',
}));

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-0000000007${String(n).padStart(2, '0')}`;
const CENTRO = id(90);
const PRODUTO = id(50);

const linha = (n: number, extra: Partial<LinhaAuditoria> = {}): LinhaAuditoria => ({
  id: id(n),
  criadoEm: '2026-12-02T13:00:01.000Z',
  ocorridoEm: '2026-12-02T13:00:00.000Z',
  origem: 'erp',
  usuarioId: id(80),
  usuarioNome: 'ADMINISTRADOR TESTE',
  autorizadoPorId: null,
  autorizadoPorNome: null,
  adminPlataformaId: null,
  terminalId: null,
  lojaId: null,
  lojaCodigo: null,
  lojaNome: null,
  entidade: 'produtos',
  registroId: PRODUTO,
  acao: 'editar',
  localizacao: 'Produtos › Cadastro de produtos',
  descricao: 'Nome: LATA → LATA GELADA',
  antes: { nome: 'LATA', precoVenda: '5.00', codigosBarras: ['7891234567895'], ncm: '22030000' },
  depois: { nome: 'LATA GELADA', precoVenda: '5.00', codigosBarras: ['7891234567895'], cest: '0302100' },
  ip: '192.0.2.10',
  userAgent: 'Navegador de teste',
  requisicaoId: id(70),
  eventoId: null,
  ...extra,
});

const LINHAS: LinhaAuditoria[] = [
  linha(1),
  linha(2, {
    origem: 'pdv',
    usuarioNome: 'OPERADOR UM',
    autorizadoPorId: id(81),
    autorizadoPorNome: 'GERENTE LIBERADOR',
    lojaId: CENTRO,
    lojaCodigo: 1,
    lojaNome: 'Loja Centro',
    entidade: 'venda',
    registroId: id(60),
    acao: 'liberacao',
    localizacao: 'PDV › Venda',
    descricao: 'Desconto acima do limite liberado',
    antes: null,
    depois: null,
  }),
];

function api(permissoes: string[], itens: LinhaAuditoria[] = LINHAS) {
  return simularApi(
    ...rotasSessao({
      permissoes,
      lojas: [{ id: CENTRO, codigo: 1, nome: 'Loja Centro', ativa: true, treino: false }],
    }),
    ({ url }) => {
      if (url.pathname === '/api/relatorios/auditoria/exportar')
        return { status: 202, corpo: { tarefaId: id(20), linhas: 60_000 } };
      if (url.pathname !== '/api/auditoria') return undefined;
      return {
        corpo: { itens, total: itens.length, pagina: 1, tamanho: 50 } satisfies RespostaAuditoria,
      };
    },
  );
}

const pedidos = (chamadas: Array<{ url: URL }>) =>
  chamadas.filter((c) => c.url.pathname === '/api/auditoria');
const TODAS = ['auditoria.ver', 'relatorios.exportar', 'produtos.ver'];

describe('<Auditoria> (ERP 17.3; REL-B9)', () => {
  it('abre gerada no dia de hoje, com as colunas da 17.3, o "Liberado por" e o link do registro', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(<Auditoria />, '/auditoria');
    const tabela = await screen.findByRole('table', { name: 'Auditoria' });
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('de')).toBe('2026-12-02');
    expect(p.get('ate')).toBe('2026-12-02');
    expect(p.get('pagina')).toBe('1');
    expect(p.get('tamanho')).toBe('50');
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    expect(cabecalho).toEqual([
      'Data/hora',
      'Usuário',
      'Liberado por',
      'Origem',
      'Localização',
      'Loja',
      'Entidade',
      'Registro',
      'Ação',
      'Descrição',
    ]);
    const linhas = [...tabela.querySelectorAll('tbody tr')] as HTMLElement[];
    const celula = (i: number, coluna: string) =>
      linhas[i]!.querySelectorAll('td')[cabecalho.indexOf(coluna)]!.textContent;
    expect(celula(1, 'Liberado por')).toBe('GERENTE LIBERADOR');
    expect(celula(1, 'Loja')).toBe('1 - Loja Centro');
    expect(celula(1, 'Origem')).toBe('PDV');
    expect(celula(1, 'Ação')).toBe('Liberação');
    expect(celula(0, 'Entidade')).toBe('Produtos');
    expect(celula(0, 'Ação')).toBe('Alterado');
    // O produto abre o formulário (com produtos.ver); a venda do caixa abre a venda só com vendas.ver: aqui, sem link.
    expect(within(linhas[0]!).getByRole('link')).toHaveAttribute('href', `/produtos/${PRODUTO}`);
    expect(within(linhas[1]!).queryByRole('link')).toBeNull();
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('sem o antes e o depois');
  });

  it('a linha da venda gravada pelo caixa (entidade venda) leva à venda com vendas.ver', async () => {
    api(['auditoria.ver', 'vendas.ver']);
    renderizarComSessao(<Auditoria />, '/auditoria');
    const tabela = await screen.findByRole('table', { name: 'Auditoria' });
    const linhas = [...tabela.querySelectorAll('tbody tr')] as HTMLElement[];
    expect(within(linhas[1]!).getByRole('link')).toHaveAttribute('href', `/vendas/${id(60)}`);
    expect(within(linhas[0]!).queryByRole('link')).toBeNull();
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('as do caixa');
  });

  it('o filtro Entidade oferece as entidades que o caixa grava (o item da venda no caixa)', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(<Auditoria />, '/auditoria?entidade=item_venda');
    await screen.findByRole('table', { name: 'Auditoria' });
    expect(pedidos(chamadas).at(-1)!.url.searchParams.get('entidade')).toBe('item_venda');
    expect(screen.getByDisplayValue('Itens de venda (caixa)')).toBeInTheDocument();
  });

  it('sem a permissão de abrir o formulário, o registro fica sem link', async () => {
    api(['auditoria.ver']);
    renderizarComSessao(<Auditoria />, '/auditoria');
    const tabela = await screen.findByRole('table', { name: 'Auditoria' });
    expect(within(tabela).queryByRole('link')).toBeNull();
  });

  it('os filtros da URL vão à consulta; o código vira registro_codigo e, com a entidade, o período sai', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(
      <Auditoria />,
      '/auditoria?entidade=produtos&registro_id=123&acao=editar&origem=erp&texto=LATA',
    );
    await screen.findByRole('table', { name: 'Auditoria' });
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('registro_codigo')).toBe('123');
    expect(p.get('registro_id')).toBeNull();
    expect(p.get('entidade')).toBe('produtos');
    expect(p.get('acao')).toBe('editar');
    expect(p.get('origem')).toBe('erp');
    expect(p.get('texto')).toBe('LATA');
    expect(p.get('de')).toBeNull();
    expect(p.get('ate')).toBeNull();
  });

  it('o id (UUID) vai como registro_id; sem a entidade, o período continua', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(<Auditoria />, `/auditoria?registro_id=${PRODUTO}&loja_id=${CENTRO}`);
    await screen.findByRole('table', { name: 'Auditoria' });
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('registro_id')).toBe(PRODUTO);
    expect(p.get('registro_codigo')).toBeNull();
    expect(p.get('loja_id')).toBe(CENTRO);
    expect(p.get('de')).toBe('2026-12-02');
  });

  it('a Data/hora abre a gaveta com o antes × depois e os campos mudados destacados', async () => {
    const usuario = userEvent.setup();
    api(TODAS);
    renderizarComSessao(<Auditoria />, '/auditoria');
    const tabela = await screen.findByRole('table', { name: 'Auditoria' });
    const linhas = [...tabela.querySelectorAll('tbody tr')] as HTMLElement[];
    await usuario.click(within(linhas[0]!).getByRole('button'));
    const gaveta = await screen.findByRole('dialog');
    const antesDepois = within(gaveta).getByRole('table', { name: 'Antes e depois' });
    const situacoes = () =>
      [...antesDepois.querySelectorAll('tbody tr')].map((tr) => [
        tr.querySelector('td')!.textContent,
        tr.getAttribute('data-situacao'),
      ]);
    expect(situacoes()).toEqual([
      ['nome', 'alterado'],
      ['ncm', 'removido'],
      ['cest', 'incluido'],
    ]);
    expect(within(antesDepois).getByText('LATA GELADA')).toBeInTheDocument();
    // Os dados técnicos só no detalhe.
    expect(within(gaveta).getByText('192.0.2.10')).toBeInTheDocument();
    expect(within(gaveta).getByText('Navegador de teste')).toBeInTheDocument();
    expect(within(gaveta).getByText(id(70))).toBeInTheDocument();
    // "Mostrar os campos iguais" traz o resto, sem destaque.
    await usuario.click(within(gaveta).getByRole('switch', { name: 'Mostrar os campos iguais' }));
    expect(situacoes()).toEqual([
      ['nome', 'alterado'],
      ['precoVenda', 'igual'],
      ['codigosBarras', 'igual'],
      ['ncm', 'removido'],
      ['cest', 'incluido'],
    ]);
  });

  it('a gaveta da linha sem antes/depois avisa', async () => {
    const usuario = userEvent.setup();
    api(TODAS);
    renderizarComSessao(<Auditoria />, '/auditoria');
    const tabela = await screen.findByRole('table', { name: 'Auditoria' });
    const linhas = [...tabela.querySelectorAll('tbody tr')] as HTMLElement[];
    await usuario.click(within(linhas[1]!).getByRole('button'));
    const gaveta = await screen.findByRole('dialog');
    expect(within(gaveta).getByText('Esta ação não guardou o antes e o depois.')).toBeInTheDocument();
    expect(within(gaveta).getByText('GERENTE LIBERADOR')).toBeInTheDocument();
  });

  it('Exportar chama a rota da auditoria com os filtros da API (o código como registro_codigo, sem a página)', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<Auditoria />, '/auditoria?entidade=produtos&registro_id=123');
    await screen.findByRole('table', { name: 'Auditoria' });
    await usuario.click(screen.getByRole('button', { name: 'Exportar' }));
    await usuario.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(await screen.findByTestId('exportacao-em-tarefa')).toHaveTextContent('60.000 linhas');
    const p = chamadas.find((c) => c.url.pathname === '/api/relatorios/auditoria/exportar')!.url.searchParams;
    expect(p.get('registro_codigo')).toBe('123');
    expect(p.get('entidade')).toBe('produtos');
    expect(p.get('formato')).toBe('csv');
    expect(p.get('pagina')).toBeNull();
  });

  it('sem relatorios.exportar, sem o Exportar', async () => {
    api(['auditoria.ver']);
    renderizarComSessao(<Auditoria />, '/auditoria');
    await screen.findByRole('table', { name: 'Auditoria' });
    expect(screen.queryByRole('button', { name: 'Exportar' })).toBeNull();
  });

  it('o item do menu está pronto e só aparece com auditoria.ver', () => {
    const item = ITENS_MENU.find((i) => i.rota === '/auditoria')!;
    expect(item.pronto).toBe(true);
    expect(podeAcessar(item, (p) => p === 'auditoria.ver')).toBe(true);
    expect(podeAcessar(item, () => false)).toBe(false);
  });
});

describe('<Historico> dos formulários (REL-B9)', () => {
  it('com auditoria.ver: a linha do tempo e o link "Abrir na Auditoria" do registro', async () => {
    const { chamadas } = api(['auditoria.ver']);
    renderizarComSessao(<Historico entidade="produtos" registroId={PRODUTO} />);
    const link = await screen.findByRole('link', { name: /Abrir na Auditoria/ });
    expect(link).toHaveAttribute('href', `/auditoria?entidade=produtos&registro_id=${PRODUTO}`);
    expect(screen.getAllByText('Alterado').length).toBeGreaterThan(0);
    // A mesma chamada de sempre.
    await waitFor(() => expect(pedidos(chamadas)).toHaveLength(1));
    const p = pedidos(chamadas)[0]!.url.searchParams;
    expect([...p.keys()].sort()).toEqual(['entidade', 'registro_id', 'tamanho']);
  });

  it('sem auditoria.ver: o aviso, sem o link', async () => {
    api([]);
    renderizarComSessao(<Historico entidade="produtos" registroId={PRODUTO} />);
    expect(await screen.findByText(/Você não tem permissão para ver a auditoria/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Abrir na Auditoria/ })).toBeNull();
  });
});
