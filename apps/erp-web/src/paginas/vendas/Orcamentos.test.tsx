import {
  calcularOrcamento,
  type ConversaoOrcamento,
  dataNoFuso,
  DIAS_VALIDADE_ORCAMENTO_PADRAO,
  type OpcoesOrcamento,
  type OrcamentoDetalhe,
  type PaginaOrcamentos,
  type PreviaOrcamento,
  type PreviaOrcamentoEntrada,
} from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ITENS_MENU } from '../../menu';
import { rotas } from '../../rotas';
import { renderizarComSessao, renderizarRotas, rotasSessao, simularApi } from '../../teste/utilidades';
import { FORMULARIOS_AUDITORIA, rotaDoRegistro } from '../auditoria/entidades';
import { ListaOrcamentos, PaginaOrcamento, somarDias, totaisOrcamentoAoVivo } from './Orcamentos';

/**
 * Vendas › Orçamentos (F3-B61; ERP 15.1; D116; README do ERP › decisão 131): a listagem com o padrão (últimos 30 dias,
 * Aberto) e as colunas, o formulário com os totais ao vivo pelo `calcularOrcamento` sobre a prévia do servidor, o
 * Gravar com os itens casados pelo id, o "Copiar texto", a reserva do caixa (só leitura e "Liberar reserva" com
 * `vendas.cancelar`) e o "Abrir registro" da Auditoria.
 */

afterEach(() => vi.unstubAllGlobals());

const LOJA = '01928f3a-0000-7000-8000-0000000000a1';
const ORC = '01928f3a-0000-7000-8000-0000000000c1';
const ITEM1 = '01928f3a-0000-7000-8000-0000000000c2';
const ITEM2 = '01928f3a-0000-7000-8000-0000000000c3';
const CERVEJA = '01928f3a-0000-7000-8000-0000000000e1';
const REFRI = '01928f3a-0000-7000-8000-0000000000e2';
const LOJAS = [{ id: LOJA, codigo: 1, nome: 'Loja 1 - Centro', ativa: true, treino: false }];

const DETALHE: OrcamentoDetalhe = {
  id: ORC,
  codigo: 12,
  lojaId: LOJA,
  lojaNome: 'Loja 1 - Centro',
  nome: 'BAR DO ZE',
  pessoaId: null,
  pessoaDocumento: null,
  email: null,
  telefone: '(11) 99999-0000',
  data: '2026-12-20',
  validoAte: '2027-01-04',
  diasValidade: 15,
  subtotalBruto: '62.00',
  descontoTipo: 'valor',
  descontoValor: '2.00',
  descontoPct: null,
  total: '60.00',
  respondido: 'nao',
  respondidoEm: null,
  respostaObservacao: null,
  situacao: 'aberto',
  status: 'aberto',
  vendedorId: null,
  vendedorNome: null,
  origem: 'erp',
  origemNumeroCaixa: null,
  ativo: true,
  condicoesPagamento: 'PIX na entrega',
  observacoes: null,
  vendaId: null,
  vendaNumeroExibicao: null,
  convertidoEm: null,
  reserva: null,
  fuso: 'America/Sao_Paulo',
  // A ordem gravada não é 1..N (um item removido e outro incluído depois): a tela mostra pela sequência.
  itens: [
    {
      id: ITEM2,
      sequencia: 5,
      produtoId: REFRI,
      produtoCodigo: 8,
      produtoTipo: 'simples',
      variacaoId: null,
      descricao: 'REFRI LATA',
      unidade: 'UN',
      quantidade: '3.000',
      precoUnitario: '4.0000',
      descontoItem: '0.00',
      valorTotal: '12.00',
      observacao: null,
    },
    {
      id: ITEM1,
      sequencia: 2,
      produtoId: CERVEJA,
      produtoCodigo: 7,
      produtoTipo: 'simples',
      variacaoId: null,
      descricao: 'CERVEJA LATA',
      unidade: 'UN',
      quantidade: '10.000',
      precoUnitario: '5.0000',
      descontoItem: '0.00',
      valorTotal: '50.00',
      observacao: null,
    },
  ],
  versao: 4,
  criadoEm: '2026-12-20T13:00:00.000Z',
  criadoPorId: null,
  criadoPorNome: 'ADMIN',
  atualizadoEm: '2026-12-20T13:00:00.000Z',
  atualizadoPorId: null,
  atualizadoPorNome: 'ADMIN',
} as OrcamentoDetalhe;

const PRECOS: Record<string, string> = { [CERVEJA]: '5.0000', [REFRI]: '4.0000' };

/** A prévia falsa: o preço do cadastro, uma linha por item. */
function previaFalsa(p: PreviaOrcamentoEntrada): PreviaOrcamento {
  const itens = p.itens ?? [];
  return {
    itens: itens.map((i) => ({
      descricao: i.produtoId === CERVEJA ? 'CERVEJA LATA' : 'REFRI LATA',
      unidade: 'UN',
      quantidade: String(i.quantidade),
      precoTabela: PRECOS[i.produtoId]!,
      precoUnitario: PRECOS[i.produtoId]!,
      origemPreco: 'orcamento',
      valorBruto: (Number(i.quantidade) * Number(PRECOS[i.produtoId])).toFixed(2),
      combo: false,
    })),
    erro: null,
    produtos: [CERVEJA, REFRI].map((id, k) => ({
      id,
      codigo: 7 + k,
      nome: id === CERVEJA ? 'CERVEJA LATA' : 'REFRI LATA',
      tipo: 'simples',
      unidade: 'UN',
      fracionavel: false,
      pedePreco: false,
      variacoes: [],
    })),
  };
}

const OPCOES: OpcoesOrcamento = {
  vendedores: [{ id: 'v1', codigo: 3, nome: 'JOANA' }],
  limiteDescontoPct: '5.0000',
  hoje: '2026-12-28',
};

function api(permissoes: string[], detalhe: OrcamentoDetalhe = DETALHE, opcoes: OpcoesOrcamento = OPCOES) {
  return simularApi(
    ...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: false }),
    ({ url, metodo, corpo }) => {
      if (url.pathname === '/api/orcamentos/opcoes') return { corpo: opcoes };
      if (url.pathname === '/api/orcamentos/previa' && metodo === 'POST')
        return { corpo: previaFalsa(corpo as PreviaOrcamentoEntrada) };
      if (url.pathname === '/api/orcamentos' && metodo === 'GET')
        return {
          corpo: {
            itens: [
              detalhe,
              {
                ...detalhe,
                id: 'o2',
                codigo: 11,
                nome: 'MERCEARIA',
                respondido: 'aprovado',
                situacao: 'aprovado',
              },
            ],
            total: 2,
            pagina: 1,
            tamanho: 50,
          } satisfies PaginaOrcamentos,
        };
      if (url.pathname === `/api/orcamentos/${ORC}` && metodo === 'PUT')
        return { corpo: { ...detalhe, versao: detalhe.versao + 1 } };
      if (url.pathname === `/api/orcamentos/${ORC}/converter` && metodo === 'POST')
        return {
          status: 201,
          corpo: {
            vendaId: '01928f3a-0000-7000-8000-0000000000f9',
            vendaNumeroExibicao: 'L01-C00-000010',
            precos: (corpo as { precos: 'manter' | 'atualizar' }).precos,
          } satisfies ConversaoOrcamento,
        };
      if (url.pathname === `/api/orcamentos/${ORC}/liberar-reserva` && metodo === 'POST')
        return { corpo: { ...detalhe, reserva: null, versao: detalhe.versao + 1 } };
      if (url.pathname === `/api/orcamentos/${ORC}`) return { corpo: detalhe };
      if (url.pathname.startsWith('/api/auditoria'))
        return { corpo: { itens: [], total: 0, pagina: 1, tamanho: 50 } };
      return undefined;
    },
  );
}

describe('Vendas › Orçamentos (F3-B61)', () => {
  it('o item no menu (pronto) e a entidade orcamentos na Auditoria, com o "Abrir registro"', () => {
    expect(ITENS_MENU.find((i) => i.rota === '/vendas/orcamentos')).toMatchObject({
      rotulo: 'Orçamentos',
      permissao: 'orcamentos.ver',
      pronto: true,
    });
    expect(FORMULARIOS_AUDITORIA.orcamentos).toEqual({
      rota: '/vendas/orcamentos',
      permissao: 'orcamentos.ver',
    });
    expect(rotaDoRegistro('orcamentos', ORC, (p) => p === 'orcamentos.ver')).toBe(
      `/vendas/orcamentos/${ORC}`,
    );
    expect(rotaDoRegistro('orcamentos', ORC, () => false)).toBeNull();
  });

  it('os totais ao vivo são os do calcularOrcamento sobre as linhas da prévia; o desconto inválido e o do combo avisam', () => {
    const previa = previaFalsa({
      lojaId: LOJA,
      itens: [
        { produtoId: CERVEJA, quantidade: '10' },
        { produtoId: REFRI, quantidade: '3' },
      ],
    });
    const t = totaisOrcamentoAoVivo(previa, [{ desconto: '10%' }, { desconto: '' }], '2,00');
    const esperado = calcularOrcamento(
      previa.itens!.map((l, i) => ({
        ...l,
        sequencia: i + 1,
        descontoItem: i === 0 ? { percentual: '10' } : null,
      })),
      { valor: '2.00' },
    );
    expect(t.calculo?.total).toBe(esperado.total);
    expect(t.calculo).toMatchObject({ subtotalBruto: '62.00', descontoItens: '5.00', total: '55.00' });
    expect(totaisOrcamentoAoVivo(previa, [{ desconto: '' }, { desconto: '' }], 'abc')).toEqual({
      calculo: null,
      erro: 'Desconto no total inválido.',
    });
    const combo = { ...previa, itens: previa.itens!.map((l) => ({ ...l, combo: true })) };
    expect(totaisOrcamentoAoVivo(combo, [{ desconto: '1' }, { desconto: '' }], '').erro).toContain('combo');
    // A prévia de outras linhas (a grade mudou desde então) não soma nada.
    expect(totaisOrcamentoAoVivo(previa, [{ desconto: '' }], '').calculo).toBeNull();
  });

  it('a listagem: o padrão (últimos 30 dias, Aberto), Respondido? e a situação', async () => {
    const { chamadas } = api(['orcamentos.ver', 'orcamentos.criar']);
    renderizarComSessao(<ListaOrcamentos />, '/vendas/orcamentos');
    const linha = (await screen.findByText('BAR DO ZE')).closest('tr')!;
    expect(linha).toHaveTextContent('Não');
    expect(screen.getByText('MERCEARIA').closest('tr')).toHaveTextContent('Sim');
    expect(screen.getByText('MERCEARIA').closest('tr')).toHaveTextContent('Respondido – aprovado');
    expect(linha).toHaveTextContent('R$ 62,00');
    expect(linha).toHaveTextContent('R$ 60,00');
    const busca = chamadas.filter((c) => c.url.pathname === '/api/orcamentos').at(-1)!.url.searchParams;
    const hoje = dataNoFuso(new Date());
    expect(busca.get('situacoes')).toBe('aberto');
    expect(busca.get('dataFinal')).toBe(hoje);
    expect(busca.get('dataInicial')).toBe(somarDias(hoje, -30));
    expect(screen.getByRole('link', { name: /Novo orçamento/ })).toHaveAttribute(
      'href',
      '/vendas/orcamentos/novo',
    );
  }, 30_000);

  it('o formulário: os itens pela sequência, o total ao vivo, o Gravar com os ids e a versão, e o Copiar texto', async () => {
    const u = userEvent.setup();
    const escrever = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: escrever } });
    const { chamadas } = api(['orcamentos.ver', 'orcamentos.editar', 'orcamentos.criar']);
    renderizarComSessao(<PaginaOrcamento />, `/vendas/orcamentos/${ORC}`, 'vendas/orcamentos/:id/:aba?');
    expect(await screen.findByRole('heading', { name: 'Orçamento 12' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('total-orcamento')).toHaveTextContent('R$ 60,00'));
    // A prévia da edição leva o id do orçamento e dos itens (o que não mudou mantém o preço gravado).
    const previa = chamadas.find((c) => c.url.pathname === '/api/orcamentos/previa')!
      .corpo as PreviaOrcamentoEntrada;
    expect(previa).toMatchObject({ orcamentoId: ORC, itens: [{ id: ITEM1 }, { id: ITEM2 }] });

    const desconto = screen.getByRole('textbox', { name: 'Desconto no total' });
    await u.clear(desconto);
    await u.type(desconto, '3');
    expect(screen.getByTestId('total-orcamento')).toHaveTextContent('R$ 59,00');
    // 3 de 62 passa do limite de 5%? Não (4,8%): sem aviso. 10% passa.
    expect(screen.queryByTestId('aviso-limite-desconto')).not.toBeInTheDocument();
    await u.clear(desconto);
    await u.type(desconto, '10%');
    expect(await screen.findByTestId('aviso-limite-desconto')).toHaveTextContent('limite (5%)');
    await u.clear(desconto);
    await u.type(desconto, '3');

    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toMatchObject({
      versao: 4,
      nome: 'BAR DO ZE',
      diasValidade: 15,
      descontoTotal: { valor: '3' },
      condicoesPagamento: 'PIX na entrega',
      itens: [
        { id: ITEM1, produtoId: CERVEJA, quantidade: '10', precoManual: null },
        { id: ITEM2, produtoId: REFRI, quantidade: '3', precoManual: null },
      ],
    });

    await u.click(screen.getByRole('button', { name: 'Copiar texto' }));
    await waitFor(() => expect(escrever).toHaveBeenCalled());
    const texto = escrever.mock.calls[0]![0] as string;
    expect(texto).toContain('*Orçamento 12* - Loja 1 - Centro');
    // Pela ordem gravada: a cerveja (sequência 2) antes do refri (5).
    expect(texto.indexOf('CERVEJA LATA')).toBeLessThan(texto.indexOf('REFRI LATA'));
  }, 30_000);

  it('o aviso do limite segue o % efetivo gravado: abrir o de 10% não avisa; subir o desconto ou baixar a base, sim', async () => {
    const u = userEvent.setup();
    // O gerente deu 10% no total (R$ 6,20 de R$ 62,00); o usuário tem 5% e não tem vendas.desconto_acima_limite.
    const dez: OrcamentoDetalhe = {
      ...DETALHE,
      descontoTipo: 'percentual',
      descontoPct: '10.0000',
      descontoValor: '6.20',
      total: '55.80',
      vendedorId: 'v9',
      vendedorNome: 'JOAO',
    };
    api(['orcamentos.ver', 'orcamentos.editar'], dez);
    renderizarComSessao(<PaginaOrcamento />, `/vendas/orcamentos/${ORC}`, 'vendas/orcamentos/:id/:aba?');
    await waitFor(() => expect(screen.getByTestId('total-orcamento')).toHaveTextContent('R$ 55,80'));
    expect(screen.queryByTestId('aviso-limite-desconto')).not.toBeInTheDocument();
    // O vendedor gravado que ficou inativo (fora da lista das opções) aparece marcado, sem sumir do campo.
    expect(screen.getByDisplayValue('JOAO (inativo)')).toBeInTheDocument();
    const desconto = screen.getByRole('textbox', { name: 'Desconto no total' });
    await u.clear(desconto);
    await u.type(desconto, '12%');
    expect(await screen.findByTestId('aviso-limite-desconto')).toHaveTextContent('limite (5%)');
    // De volta aos 10%, sem aviso; em R$ 6,20 fixos e a cerveja de 10 para 2, o % efetivo sobe (6,20 de 22,00).
    await u.clear(desconto);
    await u.type(desconto, '10%');
    await waitFor(() => expect(screen.queryByTestId('aviso-limite-desconto')).not.toBeInTheDocument());
    await u.clear(desconto);
    await u.type(desconto, '6,20');
    expect(screen.queryByTestId('aviso-limite-desconto')).not.toBeInTheDocument();
    const qtd = screen.getByRole('textbox', { name: 'Qtd da linha 1' });
    await u.clear(qtd);
    await u.type(qtd, '2');
    expect(await screen.findByTestId('aviso-limite-desconto')).toHaveTextContent('limite (5%)');
  }, 30_000);

  it('reservado por um caixa: só leitura, o aviso e "Liberar reserva" só com vendas.cancelar (com o motivo)', async () => {
    const u = userEvent.setup();
    const reservado = { ...DETALHE, reserva: { numeroCaixa: 3, reservadoAte: '2026-12-28T20:00:00.000Z' } };
    const { unmount } = (() => {
      api(['orcamentos.ver', 'orcamentos.editar'], reservado);
      return renderizarComSessao(
        <PaginaOrcamento />,
        `/vendas/orcamentos/${ORC}`,
        'vendas/orcamentos/:id/:aba?',
      );
    })();
    expect(await screen.findByTestId('aviso-reserva')).toHaveTextContent('Reservado pelo caixa 03');
    expect(screen.getByRole('button', { name: 'Gravar' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancelar orçamento' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Liberar reserva' })).not.toBeInTheDocument();
    unmount();

    const { chamadas } = api(['orcamentos.ver', 'orcamentos.editar', 'vendas.cancelar'], reservado);
    renderizarComSessao(<PaginaOrcamento />, `/vendas/orcamentos/${ORC}`, 'vendas/orcamentos/:id/:aba?');
    await u.click(await screen.findByRole('button', { name: 'Liberar reserva' }));
    const modal = await screen.findByRole('dialog', { name: 'Liberar reserva' });
    await u.type(within(modal).getByRole('textbox', { name: /Motivo/ }), 'O caixa travou com a venda aberta');
    await u.click(within(modal).getByRole('button', { name: 'Liberar reserva' }));
    await waitFor(() =>
      expect(chamadas.find((c) => c.url.pathname.endsWith('/liberar-reserva'))?.corpo).toEqual({
        motivo: 'O caixa travou com a venda aberta',
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('aviso-reserva')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Gravar' })).toBeEnabled();
  }, 30_000);

  it('o convertido não se edita nem se exclui; a rota /novo abre o formulário vazio na loja do usuário', async () => {
    api(['orcamentos.ver', 'orcamentos.editar', 'orcamentos.excluir', 'orcamentos.criar'], {
      ...DETALHE,
      status: 'convertido',
      situacao: 'convertido',
      vendaNumeroExibicao: 'L01-C00-000009',
    });
    const { unmount } = renderizarComSessao(
      <PaginaOrcamento />,
      `/vendas/orcamentos/${ORC}`,
      'vendas/orcamentos/:id/:aba?',
    );
    expect(await screen.findByTestId('aviso-convertido')).toHaveTextContent('L01-C00-000009');
    expect(screen.queryByRole('button', { name: 'Gravar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Excluir' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Duplicar' })).toBeInTheDocument();
    unmount();

    // O usuário logado é vendedor: vem como o vendedor do orçamento novo (ERP 15.1).
    api(['orcamentos.ver', 'orcamentos.criar'], DETALHE, {
      ...OPCOES,
      hoje: '2027-01-03',
      vendedores: [
        ...OPCOES.vendedores,
        { id: '01928f3a-7c1e-7b2d-9a40-5e2f1c3d4b5a', codigo: 1, nome: 'MARIA SILVA' },
      ],
    });
    renderizarRotas(rotas, '/vendas/orcamentos/novo');
    expect(await screen.findByRole('heading', { name: 'Novo orçamento' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Dias de validade' })).toHaveValue(
      String(DIAS_VALIDADE_ORCAMENTO_PADRAO),
    );
    // A data padrão é o "hoje" da loja que a API devolve (o fuso da loja), não o do navegador.
    expect(await screen.findByDisplayValue('2027-01-03')).toBeInTheDocument();
    expect(await screen.findByDisplayValue('1 - MARIA SILVA')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Histórico' })).not.toBeInTheDocument();
  }, 30_000);

  it('Converter em venda (F3-B62): com orcamentos.converter, vendas.criar e vendas.ver; Manter ou Atualizar; abre a venda; o expirado pede a confirmação', async () => {
    const u = userEvent.setup();
    const pagina = () =>
      renderizarComSessao(<PaginaOrcamento />, `/vendas/orcamentos/${ORC}`, 'vendas/orcamentos/:id/:aba?');
    const pode = ['orcamentos.ver', 'orcamentos.converter', 'vendas.criar', 'vendas.ver'];
    // Sem vendas.criar ou sem vendas.ver (a venda criada abre em seguida; ou sem orcamentos.converter), o botão não
    // aparece; reservado por um caixa ou inativo, fica desabilitado, com o motivo no title.
    for (const sem of ['vendas.criar', 'vendas.ver']) {
      api(pode.filter((x) => x !== sem));
      const r0 = pagina();
      expect(await screen.findByRole('button', { name: 'Imprimir' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Converter em venda' }), sem).not.toBeInTheDocument();
      r0.unmount();
    }
    api(pode, { ...DETALHE, ativo: false });
    let r = pagina();
    expect(await screen.findByRole('button', { name: 'Converter em venda' })).toBeDisabled();
    r.unmount();
    api(pode, { ...DETALHE, reserva: { numeroCaixa: 3, reservadoAte: '2026-12-28T20:00:00.000Z' } });
    r = pagina();
    const reservado = await screen.findByRole('button', { name: 'Converter em venda' });
    expect(reservado).toBeDisabled();
    expect(reservado).toHaveAttribute('title', expect.stringContaining('Reservado por um caixa'));
    r.unmount();

    // O válido: "Manter preços" é o padrão; o usuário escolhe Atualizar.
    let simulada = api(pode);
    r = pagina();
    await u.click(await screen.findByRole('button', { name: 'Converter em venda' }));
    let modal = await screen.findByRole('dialog', { name: 'Converter o orçamento 12 em venda' });
    expect(within(modal).getByRole('radio', { name: 'Manter preços do orçamento' })).toBeChecked();
    await u.click(within(modal).getByText('Atualizar para os preços atuais'));
    await u.click(within(modal).getByRole('button', { name: 'Converter em venda' }));
    await waitFor(() =>
      expect(simulada.chamadas.find((c) => c.url.pathname.endsWith('/converter'))?.corpo).toEqual({
        versao: DETALHE.versao,
        precos: 'atualizar',
        confirmarExpirado: false,
      }),
    );
    // Convertido, a tela abre o rascunho da venda (README do ERP › decisão 132).
    await waitFor(() =>
      expect(r.router.state.location.pathname).toBe('/vendas/01928f3a-0000-7000-8000-0000000000f9'),
    );
    r.unmount();

    // O expirado: Atualizar é o padrão e o botão espera a confirmação.
    simulada = api(pode, {
      ...DETALHE,
      situacao: 'expirado',
      validoAte: '2026-12-21',
    });
    pagina();
    await u.click(await screen.findByRole('button', { name: 'Converter em venda' }));
    modal = await screen.findByRole('dialog', { name: 'Converter o orçamento 12 em venda' });
    expect(within(modal).getByRole('radio', { name: 'Atualizar para os preços atuais' })).toBeChecked();
    const converter = within(modal).getByRole('button', { name: 'Converter em venda' });
    expect(converter).toBeDisabled();
    await u.click(within(modal).getByRole('checkbox', { name: /venceu em 21\/12\/2026/ }));
    await u.click(converter);
    await waitFor(() =>
      expect(simulada.chamadas.find((c) => c.url.pathname.endsWith('/converter'))?.corpo).toEqual({
        versao: DETALHE.versao,
        precos: 'atualizar',
        confirmarExpirado: true,
      }),
    );
  }, 30_000);
});
