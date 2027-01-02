import {
  parcelasMensaisVenda,
  type CriarRascunhoVendaEntrada,
  type OpcoesVendaErp,
  type ProdutoOpcao,
  type PaginaVendas,
  type PreviaVendaErp,
  type VendaDetalhe,
} from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rotas } from '../../rotas';
import { renderizarComSessao, renderizarRotas, rotasSessao, simularApi } from '../../teste/utilidades';
import { ABA_VENDAS } from '../configuracoes/rotulos';
import { diaOperacionalHoje } from './comum';
import { lerDescontoTela, totaisAoVivo, vencimentosGerados } from './FormularioVenda';
import { DetalheVenda, ListaVendas } from './Vendas';

/**
 * As telas da venda do ERP (F3-B58; ERP 15.4): o formulário (`/vendas/nova` e o rascunho), os totais ao vivo pelo
 * `calcularVenda` do shared sobre a prévia do servidor, os vencimentos mensais, a listagem (Documento fiscal, Nova
 * venda, Exportar em tarefa) e as chaves da venda do ERP sem o "sem efeito ainda".
 */

afterEach(() => vi.unstubAllGlobals());

const LOJA = '01928f3a-0000-7000-8000-0000000000a1';
const VENDA = '01928f3a-0000-7000-8000-0000000000d7';
const CERVEJA = '01928f3a-0000-7000-8000-0000000000e1';
const DINHEIRO = '01928f3a-0000-7000-8000-0000000000f1';
const CADERNETA = '01928f3a-0000-7000-8000-0000000000f2';
const CARTAO = '01928f3a-0000-7000-8000-0000000000f3';
/** O usuário padrão do `rotasSessao` (`utilidades.tsx`): o dono do rascunho que ele mesmo cria. */
const EU = '01928f3a-7c1e-7b2d-9a40-5e2f1c3d4b5a';
const LOJAS = [{ id: LOJA, codigo: 1, nome: 'Loja 1 - Centro', ativa: true, treino: false }];

const OPCOES: OpcoesVendaErp = {
  lojaId: LOJA,
  formas: [
    {
      id: DINHEIRO,
      descricao: 'Dinheiro',
      tipoForma: 'dinheiro',
      aPrazo: false,
      exigePessoa: false,
      permiteParcelar: false,
      parcelasMaximo: 1,
    },
    {
      id: CADERNETA,
      descricao: 'Caderneta',
      tipoForma: 'crediario',
      aPrazo: true,
      exigePessoa: true,
      permiteParcelar: true,
      parcelasMaximo: 3,
    },
    {
      id: CARTAO,
      descricao: 'Cartão de Crédito Parcelado',
      tipoForma: 'cartao_credito',
      aPrazo: false,
      exigePessoa: false,
      permiteParcelar: true,
      parcelasMaximo: 6,
    },
  ],
  vendedores: [{ id: 'u9', codigo: 9, nome: 'BIA VENDEDORA' }],
  configuracoes: {
    geraDatasParcelamento: true,
    exigeTipoFrete: false,
    forcaEscolhaVendedor: false,
    validaEstoque: false,
    permiteProdutosIguais: true,
  },
  limiteDescontoPct: '10.00',
};

/**
 * A prévia falsa: cada item vira uma linha a R$ 5,00 a unidade (o servidor de verdade usa o cadastro). Com
 * `parcelado`, o pagamento em mais de uma parcela põe o preço parcelado (R$ 5,40), como o servidor (PDV 11.2).
 */
function previaFalsa(corpo: CriarRascunhoVendaEntrada, parcelado = false): PreviaVendaErp {
  const emParcelas = parcelado && (corpo.pagamentos ?? []).some((p) => Number(p.parcelas ?? 1) > 1);
  const preco = emParcelas ? 5.4 : 5;
  return {
    itens: (corpo.itens ?? []).map((i) => ({
      linhas: [
        {
          produtoId: i.produtoId,
          variacaoId: null,
          descricao: 'CERVEJA LATA',
          unidade: 'UN',
          quantidade: Number(i.quantidade).toFixed(3),
          precoTabela: preco.toFixed(4),
          precoUnitario: preco.toFixed(4),
          origemPreco: emParcelas ? 'parcelado' : 'varejo',
          valorBruto: (Number(i.quantidade) * preco).toFixed(2),
          kitGrupoId: null,
          kitComponenteId: null,
          kitAlternativaId: null,
        },
      ],
    })),
    erro: null,
    descontoClientePct: null,
    orcamento: null,
    produtos: [
      {
        id: CERVEJA,
        codigo: 7,
        nome: 'CERVEJA LATA',
        tipo: 'simples',
        unidade: 'UN',
        fracionavel: false,
        pedePreco: false,
        variacoes: [],
        combo: [],
        complementos: [],
        lotes: [
          {
            id: 'lt1',
            variacaoId: null,
            lote: 'L-A',
            validade: '2027-01-31',
            saldo: '30.000',
            vencido: false,
          },
        ],
        saldos: [{ variacaoId: null, quantidade: '45.000' }],
      },
    ],
    avisos: [],
    credito: null,
  };
}

const ITEM = {
  id: 'i1',
  sequencia: 1,
  produtoId: CERVEJA,
  produtoCodigo: 7,
  descricao: 'CERVEJA LATA',
  codigoLido: null,
  unidade: 'UN',
  quantidade: '4.000',
  precoTabela: '5.0000',
  precoUnitario: '5.0000',
  origemPreco: 'varejo',
  valorBruto: '20.00',
  descontoItem: '0.00',
  descontoRateado: '0.00',
  valorLiquido: '20.00',
  kitDescricao: null,
  vasilhameItemOrigemId: null,
  lote: null,
  loteId: null,
  validadeLote: null,
  origemEntrada: 'teclado',
  pesoDigitado: false,
  cancelado: false,
  canceladoEm: null,
  canceladoPorNome: null,
  motivoCancelamento: null,
  custoUnitario: null,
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
} satisfies VendaDetalhe['itens'][number];

const RASCUNHO: VendaDetalhe = {
  id: VENDA,
  numero: 3,
  numeroExibicao: 'L01-C00-000003',
  tipo: 'venda',
  canal: 'erp',
  modo: 'balcao',
  status: 'rascunho',
  statusFiscal: 'nao_aplicavel',
  devolucao: 'nenhuma',
  diaOperacional: null,
  iniciadaEm: '2026-12-28T12:00:00.000Z',
  finalizadaEm: null,
  lojaId: LOJA,
  lojaCodigo: 1,
  lojaNome: 'Loja 1 - Centro',
  lojaTreino: false,
  numeroCaixa: 0,
  terminalId: null,
  terminalDescricao: null,
  sessaoCaixaId: null,
  operadorId: 'outro-usuario',
  operadorNome: 'MARIA',
  vendedorId: null,
  vendedorNome: null,
  clienteId: null,
  clienteNome: null,
  cpfCnpjNota: null,
  nomeNota: null,
  tipoPreco: 'varejo',
  qtdItens: 1,
  subtotalBruto: '20.00',
  descontoItens: '0.00',
  descontoTotal: '0.00',
  descontoTotalOrigem: null,
  acrescimoTotal: '0.00',
  total: '20.00',
  troco: '0.00',
  observacao: null,
  baixaInterna: false,
  relogioConfiavel: true,
  canceladaEm: null,
  canceladaPorNome: null,
  cancelamentoAutorizadoPorNome: null,
  motivoCancelamento: null,
  cancelamentoOrigem: null,
  formaDevolucaoCancelamento: null,
  itens: [ITEM],
  pagamentos: [],
  trocas: [],
  orcamento: null,
  alertas: [],
  contas: [],
  lucro: null,
  versao: 4,
  descontoTotalPct: null,
  clienteDescontoPct: null,
  formularioRascunho: { descontoCliente: true, descontoTotal: null, acrescimoTotal: null },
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
};

const rotasVendaErp = (detalhe: VendaDetalhe = RASCUNHO, parcelado = false) => [
  ({ url }: { url: URL }) => (url.pathname === '/api/vendas/opcoes-erp' ? { corpo: OPCOES } : undefined),
  ({ url, metodo, corpo }: { url: URL; metodo: string; corpo: unknown }) =>
    metodo === 'POST' && url.pathname === '/api/vendas/previa'
      ? { corpo: previaFalsa(corpo as CriarRascunhoVendaEntrada, parcelado) }
      : undefined,
  ({ url, metodo }: { url: URL; metodo: string }) =>
    metodo === 'GET' && url.pathname === `/api/vendas/${VENDA}` ? { corpo: detalhe } : undefined,
];

describe('as contas da tela (F3-B58)', () => {
  it('o desconto digitado: R$ com vírgula ou %; o inválido é marcado', () => {
    expect(lerDescontoTela('')).toBeNull();
    expect(lerDescontoTela('2,50')).toEqual({ valor: '2.50' });
    expect(lerDescontoTela('10%')).toEqual({ percentual: '10' });
    expect(lerDescontoTela('dez')).toBeUndefined();
  });

  it('os totais ao vivo pelo calcularVenda do shared: desconto do item, do total, acréscimo e frete', () => {
    const linha = {
      chave: 'a',
      produto: null,
      variacaoId: '',
      codigoBarrasId: null,
      loteId: '',
      quantidade: '4',
      preco: '',
      desconto: '10%',
      complementos: [],
      combo: {},
      doOrcamento: null,
    };
    const previa = previaFalsa({ lojaId: LOJA, itens: [{ produtoId: CERVEJA, quantidade: '4' }] });
    const t = totaisAoVivo(previa, [linha], {
      descontoTotal: '1,00',
      acrescimoTotal: '',
      descontoCliente: true,
      valorFrete: '5,00',
    });
    expect(t.erro).toBeNull();
    // 20,00 − 2,00 (10% no item) − 1,00 (no total) + 5,00 de frete = 22,00.
    expect(t.calculo).toMatchObject({
      subtotalBruto: '20.00',
      descontoItens: '2.00',
      descontoTotal: '1.00',
      total: '22.00',
    });
    // O desconto que passa do item é a recusa do próprio shared.
    const ruim = totaisAoVivo(previa, [{ ...linha, desconto: '30,00' }], {
      descontoTotal: '',
      acrescimoTotal: '',
      descontoCliente: true,
      valorFrete: '',
    });
    expect(ruim.calculo).toBeNull();
    expect(ruim.erro).toMatch(/desconto do item 1/);
  });

  it('os vencimentos mensais (vendas.gera_datas_parcelamento): a regra do shared, a sobra na primeira', () => {
    expect(vencimentosGerados('100,00', 3, '2026-01-31')).toEqual([
      { vencimento: '2026-02-28', valor: '33,34' },
      { vencimento: '2026-03-31', valor: '33,33' },
      { vencimento: '2026-04-30', valor: '33,33' },
    ]);
  });

  it('nenhuma chave da venda do ERP fica com "sem efeito ainda"', () => {
    for (const chave of [
      'vendas.gera_datas_parcelamento',
      'vendas.exige_tipo_frete',
      'vendas.permite_produtos_iguais',
    ]) {
      const r = ABA_VENDAS.find((x) => x.chave === chave);
      expect(r, chave).toBeDefined();
      expect(r!.semEfeito, chave).toBeUndefined();
      expect(r!.ajuda, chave).toBeTruthy();
    }
  });
});

describe('<ListaVendas> da venda do ERP (F3-B58; ERP 15.4.1)', () => {
  const PAGINA: PaginaVendas = {
    itens: [
      {
        id: VENDA,
        numero: 3,
        numeroExibicao: 'L01-C00-000003',
        clienteId: null,
        clienteNome: null,
        diaOperacional: '2026-12-28',
        iniciadaEm: '2026-12-28T12:00:00.000Z',
        finalizadaEm: '2026-12-28T12:05:00.000Z',
        tipo: 'venda',
        canal: 'erp',
        status: 'finalizada',
        devolucao: 'nenhuma',
        statusFiscal: 'nao_aplicavel',
        subtotalBruto: '20.00',
        descontos: '0.00',
        total: '20.00',
        lojaId: LOJA,
        lojaCodigo: 1,
        lojaNome: 'Loja 1 - Centro',
        lojaTreino: false,
        numeroCaixa: 0,
        operadorNome: 'MARIA',
        vendedorNome: null,
        baixaInterna: false,
      },
    ],
    total: 1,
    pagina: 1,
    tamanho: 20,
    totais: {
      quantidade: 1,
      canceladas: 0,
      totalBruto: '20.00',
      descontos: '0.00',
      totalLiquido: '20.00',
      baixasInternas: 0,
    },
  };

  it('Nova venda (vendas.criar), o caixa "ERP" e o filtro Documento fiscal: Sem documento', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.criar'], lojas: LOJAS, todasLojas: true }),
      ({ url }) => (url.pathname === '/api/vendas' ? { corpo: PAGINA } : undefined),
    );
    renderizarComSessao(<ListaVendas />, '/vendas');
    await screen.findByText('L01-C00-000003');
    expect(screen.getByRole('link', { name: 'Nova venda' })).toHaveAttribute('href', '/vendas/nova');
    expect(within(screen.getByRole('table')).getByText(/Cx ERP/)).toBeInTheDocument();
    expect(
      chamadas.find((c) => c.url.pathname === '/api/vendas')!.url.searchParams.get('documentoFiscal'),
    ).toBe('todos');
    await u.click(screen.getByRole('combobox', { name: 'Documento fiscal' }));
    await u.click(await screen.findByRole('option', { name: 'Sem documento', hidden: true }));
    await u.click(screen.getByRole('button', { name: 'Pesquisar' }));
    await waitFor(() =>
      expect(
        chamadas
          .filter((c) => c.url.pathname === '/api/vendas')
          .at(-1)!
          .url.searchParams.get('documentoFiscal'),
      ).toBe('sem_documento'),
    );
  }, 30_000);

  it('sem vendas.criar não há Nova venda; o Exportar grande vira tarefa (202) com o aviso', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.exportar'], lojas: LOJAS, todasLojas: true }),
      ({ url }) => (url.pathname === '/api/vendas' ? { corpo: PAGINA } : undefined),
      ({ url }) =>
        url.pathname === '/api/vendas/exportacao'
          ? { status: 202, corpo: { tarefaId: 't1', linhas: 60000 } }
          : undefined,
    );
    renderizarComSessao(<ListaVendas />, '/vendas');
    await screen.findByText('L01-C00-000003');
    expect(screen.queryByRole('link', { name: 'Nova venda' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Exportar' }));
    await u.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(await screen.findByText('Exportação em segundo plano')).toBeInTheDocument();
    const pedido = chamadas.find((c) => c.url.pathname === '/api/vendas/exportacao')!;
    expect(pedido.url.searchParams.get('formato')).toBe('csv');
    expect(pedido.url.searchParams.get('documentoFiscal')).toBe('todos');
  }, 30_000);
});

describe('o formulário da venda do ERP (F3-B58; ERP 15.4.2)', () => {
  it('/vendas/nova abre o formulário (a rota vem antes de /vendas/:id), com o aviso fixo da F3-Q38', async () => {
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.criar'], lojas: LOJAS, todasLojas: false }),
      ...rotasVendaErp(),
    );
    renderizarRotas(rotas, '/vendas/nova');
    expect(await screen.findByRole('heading', { name: 'Nova venda' })).toBeInTheDocument();
    expect(screen.getByTestId('aviso-sem-documento')).toHaveTextContent(
      'Sem documento fiscal: emita a nota no Nuvem3 até a fase fiscal.',
    );
    for (const aba of ['Dados gerais', 'Complementos', 'Financeiro', 'Documento fiscal'])
      expect(screen.getByRole('tab', { name: aba })).toBeInTheDocument();
    for (const botao of ['Gravar', 'Finalizar', 'Cancelar', 'Voltar'])
      expect(screen.getByRole('button', { name: botao })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Itens da venda' })).toBeInTheDocument();
  }, 30_000);

  it('sem vendas.criar, /vendas/nova é sem permissão (D244: o vendas.editar não cria; o POST /vendas o recusaria)', async () => {
    for (const permissoes of [['vendas.ver'], ['vendas.ver', 'vendas.editar']]) {
      simularApi(...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: false }), ...rotasVendaErp());
      const { unmount } = renderizarRotas(rotas, '/vendas/nova');
      expect(await screen.findByRole('heading', { name: 'Sem permissão' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Nova venda' })).not.toBeInTheDocument();
      unmount();
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it('o Finalizar recusado da venda nova abre o rascunho criado: a nova tentativa não cria outro', async () => {
    const u = userEvent.setup();
    const CERVEJA_OPCAO: ProdutoOpcao = {
      id: CERVEJA,
      codigo: 7,
      nome: 'CERVEJA LATA',
      tipo: 'simples',
      ativo: true,
      unidadeId: 'u1',
      unidadeSigla: 'UN',
      permiteFracao: false,
      controlaEstoque: true,
      ean: null,
      precoVenda: '5.0000',
      precoAtacado: null,
      qtdMinimaAtacado: null,
      precoCusto: null,
      grupoPrecoQuantidadeId: null,
    };
    const CRIADO: VendaDetalhe = {
      ...RASCUNHO,
      operadorId: EU,
      itens: [{ ...ITEM, quantidade: '1.000', valorBruto: '5.00', valorLiquido: '5.00' }],
      subtotalBruto: '5.00',
      total: '5.00',
      versao: 1,
    };
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.criar'], lojas: LOJAS, todasLojas: false }),
      ({ url }) => (url.pathname === '/api/produtos/busca' ? { corpo: [CERVEJA_OPCAO] } : undefined),
      ({ url, metodo }) =>
        metodo === 'POST' && url.pathname === '/api/vendas' ? { status: 201, corpo: CRIADO } : undefined,
      ({ url, metodo }) =>
        metodo === 'POST' && url.pathname === `/api/vendas/${VENDA}/finalizar`
          ? {
              status: 422,
              corpo: {
                codigo: 'REGRA_NEGOCIO',
                mensagem: 'Os pagamentos não fecham com o total da venda.',
                detalhes: { codigo: 'pagamentos_diferentes_do_total' },
              },
            }
          : undefined,
      ...rotasVendaErp(CRIADO),
    );
    renderizarRotas(rotas, '/vendas/nova');
    await screen.findByRole('heading', { name: 'Nova venda' });
    const grade = screen.getByRole('table', { name: 'Itens da venda' });
    await u.type(within(grade).getByLabelText('Produto da linha 1'), 'cerveja');
    await u.click(
      await screen.findByRole('option', { name: '7 - CERVEJA LATA', hidden: true }, { timeout: 3000 }),
    );
    await waitFor(() => expect(screen.getAllByTestId('total-venda')[0]).toHaveTextContent('R$ 5,00'));
    const finalizarUmaVez = async () => {
      await u.click(screen.getByRole('button', { name: 'Finalizar' }));
      await u.click(await screen.findByRole('button', { name: 'Confirmar e finalizar' }));
    };
    await finalizarUmaVez();
    // A tela passa a ser a do rascunho criado (o mesmo id), com a recusa à vista.
    expect(await screen.findByRole('heading', { name: 'Venda L01-C00-000003' })).toBeInTheDocument();
    expect(await screen.findByTestId('recusa-venda')).toHaveTextContent(
      'Os pagamentos não fecham com o total da venda.',
    );
    const posts = () =>
      chamadas.filter((c) => c.metodo === 'POST' && c.url.pathname === '/api/vendas').length;
    const finalizacoes = () =>
      chamadas.filter((c) => c.url.pathname === `/api/vendas/${VENDA}/finalizar`).length;
    expect(posts()).toBe(1);
    expect(finalizacoes()).toBe(1);
    // A segunda tentativa vai para o mesmo rascunho (com a versão dele), sem outro POST /vendas.
    await waitFor(() => expect(screen.getAllByTestId('total-venda')[0]).toHaveTextContent('R$ 5,00'));
    await finalizarUmaVez();
    await waitFor(() => expect(finalizacoes()).toBe(2));
    expect(posts()).toBe(1);
    const segunda = chamadas.filter((c) => c.url.pathname === `/api/vendas/${VENDA}/finalizar`).at(-1)!;
    expect(segunda.corpo).toMatchObject({ versao: 1 });
  }, 30_000);

  it('o rascunho reabre no formulário: a prévia, o Saldo, e os totais ao vivo sem esperar a rede', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.editar'], lojas: LOJAS, todasLojas: false }),
      ...rotasVendaErp(),
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    expect(await screen.findByRole('heading', { name: 'Venda L01-C00-000003' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('total-venda')).toHaveTextContent('R$ 20,00'));
    expect(screen.getByTestId('saldo-linha')).toHaveTextContent('45');
    const previas = () => chamadas.filter((c) => c.url.pathname === '/api/vendas/previa').length;
    const antes = previas();
    await u.click(screen.getByRole('tab', { name: 'Financeiro' }));
    await u.type(screen.getByRole('textbox', { name: 'Desconto no total' }), '10%');
    // O total muda na hora; o desconto do total não pede prévia nova: passada a folga de 400 ms da prévia (com sobra),
    // nenhuma saiu, e a última não leva o desconto do total.
    expect(screen.getAllByTestId('total-venda')[0]).toHaveTextContent('R$ 18,00');
    await new Promise((r) => setTimeout(r, 700));
    expect(previas()).toBe(antes);
    const ultima = chamadas.filter((c) => c.url.pathname === '/api/vendas/previa').at(-1)!;
    expect(ultima.corpo).not.toHaveProperty('descontoTotal');
    // 10% cabe no limite do usuário (10%): sem o aviso do limite.
    expect(screen.queryByTestId('aviso-limite-desconto')).not.toBeInTheDocument();
  }, 30_000);

  it('a venda convertida de um orçamento (F3-B62, D258): o aviso, o desconto da linha só o do usuário, a prévia com o rascunho e o vínculo', async () => {
    const u = userEvent.setup();
    const REFRI = '01928f3a-0000-7000-8000-0000000000e2';
    const ITEM_ORC = '01928f3a-0000-7000-8000-0000000000c2';
    const ORC = '01928f3a-0000-7000-8000-0000000000c1';
    const DO_ORCAMENTO: VendaDetalhe = {
      ...RASCUNHO,
      operadorId: '01928f3a-7c1e-7b2d-9a40-5e2f1c3d4b5a',
      orcamento: { id: ORC, codigo: 12, precos: 'manter' },
      descontoItens: '3.00',
      descontoTotal: '1.00',
      descontoTotalOrigem: 'orcamento',
      total: '16.00',
      // R$ 1,00 do usuário e R$ 2,00 do orçamento no item.
      itens: [
        {
          ...ITEM,
          origemPreco: 'orcamento',
          descontoItem: '3.00',
          valorLiquido: '16.00',
          itemOrcamentoId: ITEM_ORC,
          descontoItemOrcamento: '2.00',
        },
      ],
    };
    const { chamadas } = simularApi(
      ...rotasSessao({
        permissoes: ['vendas.ver', 'vendas.editar', 'orcamentos.ver'],
        lojas: LOJAS,
        todasLojas: false,
      }),
      ({ url, metodo, corpo }) =>
        metodo === 'POST' && url.pathname === '/api/vendas/previa'
          ? {
              corpo: {
                ...previaFalsa(corpo as CriarRascunhoVendaEntrada),
                orcamento: {
                  id: ORC,
                  codigo: 12,
                  precos: 'manter',
                  descontoOrcamento: '1.00',
                  descontoItensOrcamento: ['2.00'],
                },
              } satisfies PreviaVendaErp,
            }
          : undefined,
      ({ url }) =>
        url.pathname === '/api/produtos/busca'
          ? {
              corpo: [
                {
                  id: REFRI,
                  codigo: 8,
                  nome: 'REFRI LATA',
                  tipo: 'simples',
                  ativo: true,
                  unidadeId: 'u1',
                  unidadeSigla: 'UN',
                  permiteFracao: false,
                  controlaEstoque: true,
                  ean: null,
                  precoVenda: '4.0000',
                  precoAtacado: null,
                  qtdMinimaAtacado: null,
                  precoCusto: null,
                  grupoPrecoQuantidadeId: null,
                } satisfies ProdutoOpcao,
              ],
            }
          : undefined,
      ...rotasVendaErp(DO_ORCAMENTO),
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    const aviso = await screen.findByTestId('aviso-orcamento-da-venda');
    expect(aviso).toHaveTextContent('Venda do orçamento 12 com os preços do orçamento');
    expect(within(aviso).getByRole('link', { name: '12' })).toHaveAttribute(
      'href',
      `/vendas/orcamentos/${ORC}`,
    );
    // 20,00 − 1,00 (do usuário) − 2,00 (do orçamento no item) − 1,00 (do orçamento no total).
    await waitFor(() => expect(screen.getAllByTestId('total-venda')[0]).toHaveTextContent('R$ 16,00'));
    expect(screen.getByDisplayValue('1,00')).toBeInTheDocument();
    const previa = chamadas.filter((c) => c.url.pathname === '/api/vendas/previa').at(-1)!;
    expect(previa.corpo).toMatchObject({
      vendaId: VENDA,
      itens: [
        { produtoId: CERVEJA, quantidade: '4', descontoItem: { valor: '1.00' }, itemOrcamentoId: ITEM_ORC },
      ],
    });
    // Os descontos do orçamento ficam fora do limite (10%): R$ 1,00 do usuário em R$ 20,00 não avisa.
    expect(screen.queryByTestId('aviso-limite-desconto')).not.toBeInTheDocument();
    // Trocar o produto da linha solta o vínculo (D258: vira item novo; a API recusaria o item de outro produto).
    const grade = screen.getByRole('table', { name: 'Itens da venda' });
    const campo = within(grade).getByLabelText('Produto da linha 1');
    await u.clear(campo);
    await u.type(campo, 'refri');
    await u.click(
      await screen.findByRole('option', { name: '8 - REFRI LATA', hidden: true }, { timeout: 3000 }),
    );
    await waitFor(() =>
      expect(chamadas.filter((c) => c.url.pathname === '/api/vendas/previa').at(-1)!.corpo).toMatchObject({
        itens: [{ produtoId: REFRI, itemOrcamentoId: null }],
      }),
    );
  }, 30_000);

  it('o lote vencido não é oferecido (D287 (A)) e o FEFO diz que pula o vencido (D290 (A)); o já gravado que venceu aparece para ser trocado', async () => {
    const lotes = [
      { id: 'lt1', variacaoId: null, lote: 'L-A', validade: '2027-01-31', saldo: '30.000', vencido: false },
      { id: 'lt2', variacaoId: null, lote: 'L-V', validade: '2026-12-01', saldo: '5.000', vencido: true },
    ];
    const comLotes = ({ url, metodo, corpo }: { url: URL; metodo: string; corpo: unknown }) => {
      if (metodo !== 'POST' || url.pathname !== '/api/vendas/previa') return undefined;
      const previa = previaFalsa(corpo as CriarRascunhoVendaEntrada);
      return { corpo: { ...previa, produtos: previa.produtos.map((p) => ({ ...p, lotes })) } };
    };
    const opcoesDoLote = async () => {
      const lote = await screen.findByRole('combobox', { name: 'Lote da linha 1' });
      await waitFor(() => expect(within(lote).getAllByRole('option').length).toBeGreaterThan(1));
      return within(lote)
        .getAllByRole('option')
        .map((o) => o.textContent);
    };
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.editar'], lojas: LOJAS, todasLojas: false }),
      comLotes,
      ...rotasVendaErp(),
    );
    const { unmount } = renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    expect(await screen.findByRole('heading', { name: 'Venda L01-C00-000003' })).toBeInTheDocument();
    expect(await opcoesDoLote()).toEqual([
      'FEFO (o que vence primeiro, sem os vencidos)',
      'L-A · val. 31/01/2027 (30)',
    ]);
    unmount();

    // O rascunho gravado com o lote que venceu depois: a opção fica, marcada, para o usuário escolher outro.
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.editar'], lojas: LOJAS, todasLojas: false }),
      comLotes,
      ...rotasVendaErp({
        ...RASCUNHO,
        itens: [{ ...ITEM, lote: 'L-V', loteId: 'lt2', validadeLote: '2026-12-01' }],
      }),
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    expect(await screen.findByRole('heading', { name: 'Venda L01-C00-000003' })).toBeInTheDocument();
    expect(await opcoesDoLote()).toEqual([
      'FEFO (o que vence primeiro, sem os vencidos)',
      'L-A · val. 31/01/2027 (30)',
      'L-V · val. 01/12/2026 (5) · vencido: escolha outro',
    ]);
    expect(screen.getByRole('combobox', { name: 'Lote da linha 1' })).toHaveValue('lt2');
  }, 30_000);

  it('o desconto acima do limite do usuário (limiteDescontoPct) avisa antes de gravar; com a permissão, não', async () => {
    const u = userEvent.setup();
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.editar'], lojas: LOJAS, todasLojas: false }),
      ...rotasVendaErp(),
    );
    const { unmount } = renderizarComSessao(
      <DetalheVenda />,
      `/vendas/${VENDA}/financeiro`,
      'vendas/:id/:aba?',
    );
    await waitFor(() => expect(screen.getAllByTestId('total-venda')[0]).toHaveTextContent('R$ 20,00'));
    await u.type(screen.getByRole('textbox', { name: 'Desconto no total' }), '20%');
    expect(await screen.findByTestId('aviso-limite-desconto')).toHaveTextContent(
      'O desconto passa do seu limite (10%)',
    );
    unmount();
    vi.unstubAllGlobals();
    simularApi(
      ...rotasSessao({
        permissoes: ['vendas.ver', 'vendas.editar', 'vendas.desconto_acima_limite'],
        lojas: LOJAS,
        todasLojas: false,
      }),
      ...rotasVendaErp(),
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}/financeiro`, 'vendas/:id/:aba?');
    await waitFor(() => expect(screen.getAllByTestId('total-venda')[0]).toHaveTextContent('R$ 20,00'));
    await u.type(screen.getByRole('textbox', { name: 'Desconto no total' }), '20%');
    await waitFor(() => expect(screen.getAllByTestId('total-venda')[0]).toHaveTextContent('R$ 16,00'));
    expect(screen.queryByTestId('aviso-limite-desconto')).not.toBeInTheDocument();
  }, 30_000);

  it('o pagamento em parcelas com o preço parcelado pede a confirmação do novo total; não confirmar volta a 1 parcela', async () => {
    const u = userEvent.setup();
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.editar'], lojas: LOJAS, todasLojas: false }),
      ...rotasVendaErp(RASCUNHO, true),
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}/financeiro`, 'vendas/:id/:aba?');
    await waitFor(() => expect(screen.getAllByTestId('total-venda')[0]).toHaveTextContent('R$ 20,00'));
    await u.selectOptions(screen.getByRole('combobox', { name: 'Forma do pagamento 1' }), CARTAO);
    const parcelas = () => screen.getByRole('textbox', { name: 'Parcelas do pagamento 1' });
    await u.tripleClick(parcelas());
    await u.keyboard('3');
    // 4 × R$ 5,40 (o preço parcelado da prévia) = R$ 21,60.
    const dialogo = await screen.findByRole('dialog', { name: 'Preço parcelado' });
    expect(within(dialogo).getByTestId('total-parcelado')).toHaveTextContent('R$ 21,60');
    await u.click(within(dialogo).getByRole('button', { name: 'Voltar a 1 parcela' }));
    await waitFor(() => expect(parcelas()).toHaveValue('1'));
    await waitFor(() => expect(screen.getAllByTestId('total-venda')[0]).toHaveTextContent('R$ 20,00'));
    expect(screen.queryByRole('dialog', { name: 'Preço parcelado' })).not.toBeInTheDocument();
    // De novo, agora confirmando: as parcelas ficam e o total novo vale.
    await u.tripleClick(parcelas());
    await u.keyboard('3');
    const outra = await screen.findByRole('dialog', { name: 'Preço parcelado' });
    await u.click(within(outra).getByRole('button', { name: 'Confirmar o novo total' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Preço parcelado' })).not.toBeInTheDocument(),
    );
    expect(parcelas()).toHaveValue('3');
    expect(screen.getAllByTestId('total-venda')[0]).toHaveTextContent('R$ 21,60');
  }, 30_000);

  it('a forma a prazo com a chave ligada gera os vencimentos mensais, editáveis, e o Finalizar os manda', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.editar'], lojas: LOJAS, todasLojas: false }),
      ...rotasVendaErp({
        ...RASCUNHO,
        clienteId: '01928f3a-0000-7000-8000-0000000000c9',
        clienteNome: 'BAR DO ZE',
      }),
      ({ url, metodo }) =>
        metodo === 'POST' && url.pathname === `/api/vendas/${VENDA}/finalizar`
          ? { corpo: { ...RASCUNHO, status: 'finalizada', jaFinalizada: false, avisos: [] } }
          : undefined,
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}/financeiro`, 'vendas/:id/:aba?');
    await waitFor(() => expect(screen.getAllByTestId('total-venda')[0]).toHaveTextContent('R$ 20,00'));
    await u.selectOptions(screen.getByRole('combobox', { name: 'Forma do pagamento 1' }), CADERNETA);
    await u.tripleClick(screen.getByRole('textbox', { name: 'Parcelas do pagamento 1' }));
    await u.keyboard('2');
    const esperado = parcelasMensaisVenda(diaOperacionalHoje(), '20.00', 2);
    await waitFor(() =>
      expect(screen.getByLabelText('Vencimento 2 do pagamento 1')).toHaveValue(esperado[1]!.vencimento),
    );
    expect(screen.getByRole('textbox', { name: 'Valor da parcela 1 do pagamento 1' })).toHaveValue('10,00');
    // Editável: a primeira parcela muda de data e não é gerada de novo.
    const primeira = screen.getByLabelText('Vencimento 1 do pagamento 1');
    await u.clear(primeira);
    await u.type(primeira, '2027-03-10');
    expect(screen.getByTestId('falta-pagar')).toHaveTextContent('Pagamentos conferem com o total.');
    await u.click(screen.getByRole('button', { name: 'Finalizar' }));
    await u.click(await screen.findByRole('button', { name: 'Confirmar e finalizar' }));
    await waitFor(() =>
      expect(chamadas.some((c) => c.url.pathname === `/api/vendas/${VENDA}/finalizar`)).toBe(true),
    );
    const corpo = chamadas.find((c) => c.url.pathname === `/api/vendas/${VENDA}/finalizar`)!.corpo as {
      versao: number;
      pagamentos: { formaPagamentoId: string; parcelas: number; vencimentos: { vencimento: string }[] }[];
      itens: { produtoId: string; quantidade: string }[];
    };
    expect(corpo.versao).toBe(4);
    expect(corpo.itens).toEqual([expect.objectContaining({ produtoId: CERVEJA, quantidade: '4' })]);
    expect(corpo.pagamentos).toEqual([
      expect.objectContaining({
        formaPagamentoId: CADERNETA,
        parcelas: 2,
        vencimentos: [
          { vencimento: '2027-03-10', valor: '10.00' },
          { vencimento: esperado[1]!.vencimento, valor: '10.00' },
        ],
      }),
    ]);
  }, 30_000);

  it('a recusa sem estoque do Finalizar mostra o que falta', async () => {
    const u = userEvent.setup();
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.editar'], lojas: LOJAS, todasLojas: false }),
      ...rotasVendaErp({
        ...RASCUNHO,
        pagamentos: [
          {
            id: 'pg1',
            sequencia: 1,
            formaPagamentoId: DINHEIRO,
            descricaoForma: 'Dinheiro',
            tipoForma: 'dinheiro',
            valor: '20.00',
            valorRecebido: null,
            troco: '0.00',
            parcelas: 1,
            status: 'pendente',
            bandeiraNome: null,
            nsu: null,
            autorizacao: null,
            autorizadoPorNome: null,
            vencimentos: [],
          },
        ],
      }),
      ({ url, metodo }) =>
        metodo === 'POST' && url.pathname === `/api/vendas/${VENDA}/finalizar`
          ? {
              status: 422,
              corpo: {
                codigo: 'REGRA_NEGOCIO',
                mensagem: 'Sem estoque para finalizar a venda.',
                detalhes: {
                  codigo: 'sem_estoque',
                  itens: [{ produtoId: CERVEJA, variacaoId: null, produto: 'CERVEJA LATA', falta: '2.000' }],
                },
              },
            }
          : undefined,
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    await waitFor(() => expect(screen.getByTestId('total-venda')).toHaveTextContent('R$ 20,00'));
    await u.click(screen.getByRole('button', { name: 'Finalizar' }));
    await u.click(await screen.findByRole('button', { name: 'Confirmar e finalizar' }));
    const recusa = await screen.findByTestId('recusa-venda');
    expect(recusa).toHaveTextContent('Sem estoque para finalizar a venda.');
    expect(recusa).toHaveTextContent('CERVEJA LATA: faltam 2');
  }, 30_000);

  it('o limite de crédito (F4-B24): o disponível na aba Financeiro; a recusa oferece "Vender assim mesmo" só a quem pode', async () => {
    const CREDITO = {
      pessoaId: 'c1',
      limite: '50.00',
      limiteProprio: true,
      saldoAberto: '40.00',
      reservado: '0.00',
      disponivel: '10.00',
      aPrazo: '20.00',
      atraso: 0,
      diasBloqueioAtraso: 30,
      motivo: 'limite' as const,
    };
    const PAGAMENTO = {
      id: 'pg1',
      sequencia: 1,
      formaPagamentoId: DINHEIRO,
      descricaoForma: 'Dinheiro',
      tipoForma: 'dinheiro',
      valor: '20.00',
      valorRecebido: null,
      troco: '0.00',
      parcelas: 1,
      status: 'pendente',
      bandeiraNome: null,
      nsu: null,
      autorizacao: null,
      autorizadoPorNome: null,
      vencimentos: [],
    };
    // Sem `contas_receber.ver` (D306), a API manda o crédito sem o em aberto, o reservado e o atraso.
    const SEM_RECEBER = { ...CREDITO, saldoAberto: null, reservado: null, atraso: null };
    const rotas = (permissoes: string[]) => [
      ...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: false }),
      ({ url, metodo, corpo }: { url: URL; metodo: string; corpo: unknown }) =>
        metodo === 'POST' && url.pathname === '/api/vendas/previa'
          ? {
              corpo: {
                ...previaFalsa(corpo as CriarRascunhoVendaEntrada),
                avisos: [{ codigo: 'limite_credito', mensagem: 'O valor a prazo passa do disponível.' }],
                credito: permissoes.includes('contas_receber.ver') ? CREDITO : SEM_RECEBER,
              },
            }
          : undefined,
      ...rotasVendaErp({ ...RASCUNHO, pagamentos: [PAGAMENTO] }),
      ({ url, metodo, corpo }: { url: URL; metodo: string; corpo: unknown }) =>
        metodo === 'POST' && url.pathname === `/api/vendas/${VENDA}/finalizar`
          ? (corpo as { confirmarLimite?: boolean }).confirmarLimite
            ? { corpo: { ...RASCUNHO, status: 'finalizada', jaFinalizada: false, avisos: [] } }
            : {
                status: 422,
                corpo: {
                  codigo: 'REGRA_NEGOCIO',
                  mensagem: 'O valor a prazo (R$ 20,00) passa do disponível do cliente (R$ 10,00).',
                  detalhes: {
                    codigo: 'limite_credito_excedido',
                    credito: CREDITO,
                    podeLiberar: permissoes.includes('pessoas.editar_credito'),
                  },
                },
              }
          : undefined,
    ];

    // Sem `pessoas.editar_credito`: a recusa, sem o botão.
    const u = userEvent.setup();
    simularApi(...rotas(['vendas.ver', 'vendas.editar']));
    const { unmount } = renderizarComSessao(
      <DetalheVenda />,
      `/vendas/${VENDA}/financeiro`,
      'vendas/:id/:aba?',
    );
    expect(await screen.findByTestId('credito-cliente')).toHaveTextContent('disponível R$ 10,00');
    expect(screen.getByTestId('credito-cliente')).not.toHaveTextContent('em aberto');
    expect(screen.getByTestId('aviso-limite')).toHaveTextContent('passa do disponível');
    await u.click(screen.getByRole('button', { name: 'Finalizar' }));
    await u.click(await screen.findByRole('button', { name: 'Confirmar e finalizar' }));
    expect(await screen.findByTestId('recusa-venda')).toHaveTextContent('passa do disponível do cliente');
    expect(screen.queryByTestId('vender-assim-mesmo')).not.toBeInTheDocument();
    unmount();

    // Com a permissão: o "Vender assim mesmo" finaliza de novo com a confirmação.
    const { chamadas } = simularApi(
      ...rotas(['vendas.ver', 'vendas.editar', 'pessoas.editar_credito', 'contas_receber.ver']),
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}/financeiro`, 'vendas/:id/:aba?');
    expect(await screen.findByTestId('credito-cliente')).toHaveTextContent('em aberto R$ 40,00');
    await u.click(screen.getByRole('button', { name: 'Finalizar' }));
    await u.click(await screen.findByRole('button', { name: 'Confirmar e finalizar' }));
    await u.click(await screen.findByTestId('vender-assim-mesmo'));
    await waitFor(() =>
      expect(
        chamadas.some(
          (c) =>
            c.url.pathname === `/api/vendas/${VENDA}/finalizar` &&
            (c.corpo as { confirmarLimite?: boolean }).confirmarLimite === true,
        ),
      ).toBe(true),
    );
  }, 30_000);

  it('o rascunho de outro usuário, só com vendas.criar, abre só para leitura', async () => {
    simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.criar'], lojas: LOJAS, todasLojas: false }),
      ...rotasVendaErp(),
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    expect(await screen.findByRole('heading', { name: 'Venda L01-C00-000003' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Gravar' })).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Itens da venda' })).toHaveTextContent('Varejo');
  }, 30_000);

  it('a venda do ERP finalizada: complementos editáveis (sem o valor do frete), lote e origem do preço nos itens', async () => {
    const u = userEvent.setup();
    const FINALIZADA: VendaDetalhe = {
      ...RASCUNHO,
      status: 'finalizada',
      finalizadaEm: '2026-12-28T12:05:00.000Z',
      valorFrete: '7.00',
      itens: [{ ...ITEM, lote: 'L-A', loteId: 'lt1', validadeLote: '2027-01-31', origemPreco: 'manual' }],
    };
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['vendas.ver', 'vendas.editar'], lojas: LOJAS, todasLojas: false }),
      ...rotasVendaErp(FINALIZADA),
      ({ url, metodo }) =>
        metodo === 'PUT' && url.pathname === `/api/vendas/${VENDA}/complementos`
          ? { corpo: { ...FINALIZADA, versao: 5 } }
          : undefined,
      // A loja usa recibo (`vendas.usa_recibo`) e tem o template: o Imprimir oferece o recibo não fiscal.
      ({ url }) =>
        url.pathname === '/api/templates-documentos/padrao' && url.searchParams.get('tipo') === 'recibo_venda'
          ? {
              corpo: {
                template: { id: 't1', tipo: 'recibo_venda' },
                valoresBase: {},
                fuso: 'America/Sao_Paulo',
                emUso: true,
              },
            }
          : undefined,
    );
    renderizarComSessao(<DetalheVenda />, `/vendas/${VENDA}`, 'vendas/:id/:aba?');
    const itens = await screen.findByRole('table', { name: 'Itens da venda' });
    expect(itens).toHaveTextContent('L-A');
    expect(itens).toHaveTextContent('val. 31/01/2027');
    expect(within(itens).getByTestId('origem-preco')).toHaveTextContent('Preço digitado');
    expect(screen.getByTestId('aviso-sem-documento')).toBeInTheDocument();
    const imprimir = await screen.findByRole('button', { name: 'Imprimir', expanded: false });
    await u.click(imprimir);
    await waitFor(() => expect(imprimir).toHaveAttribute('aria-expanded', 'true'));
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual([
      'Venda (A4)',
      'Recibo não fiscal',
    ]);
    await u.keyboard('{Escape}');
    await u.click(screen.getByRole('tab', { name: 'Complementos' }));
    expect(
      within(await screen.findByRole('tabpanel', { name: 'Complementos' })).getByText('R$ 7,00'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Valor do frete' })).not.toBeInTheDocument();
    await u.type(screen.getByRole('textbox', { name: 'Observação' }), 'Entregar pela manhã');
    await u.click(screen.getByRole('button', { name: 'Gravar complementos' }));
    await waitFor(() =>
      expect(
        chamadas.some((c) => c.metodo === 'PUT' && c.url.pathname === `/api/vendas/${VENDA}/complementos`),
      ).toBe(true),
    );
    const corpo = chamadas.find((c) => c.metodo === 'PUT')!.corpo as Record<string, unknown>;
    expect(corpo).toMatchObject({ versao: 4, observacao: 'Entregar pela manhã' });
    expect(corpo).not.toHaveProperty('valorFrete');
  }, 30_000);
});
