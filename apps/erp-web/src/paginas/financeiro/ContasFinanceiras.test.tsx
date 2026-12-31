/**
 * As telas de contas a pagar e a receber (ERP 14.2, 14.3, 14.5; F4-B9; README do ERP › decisão 142): os filtros da
 * listagem na URL (a Situação e o Vencimento padrão vão à API; os apagados viram "todas" e "todos os vencimentos"), a
 * parcela "2/5", a Atrasada exibida e os totais do rodapé; a grade de parcelas que não fecha com o total gerado (a
 * falta em vermelho e a gravação que espera, as contas em decimal); o código de barras que preenche o valor e o
 * vencimento vazios e avisa o valor divergente; o gerador que não tira a parcela fixa do lugar; o Renegociar só com uma
 * pessoa; a duplicidade provável que pergunta e grava com a confirmação; a aba Parcelas e baixas com os botões pela
 * permissão (Baixar, Cancelar parcela, Estornar baixa, Imprimir recibo); a conta de origem automática com os valores
 * travados; os botões da recorrência mensal pela permissão (F4-B10); e o link "Registro" da Auditoria
 * (`rotaDoRegistro` e o `AbrirConta`, que acha o tipo da conta).
 */
import {
  mesDaData,
  SITUACOES_FILTRO_PADRAO,
  type BaixaParcelaDetalhe,
  type ContaFinanceiraDetalhe,
  type ListagemContas,
  type OpcoesContas,
  type ParcelaContaDetalhe,
  type ParcelaContaLinha,
} from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useParams } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { FORMULARIOS_AUDITORIA, rotaDoRegistro } from '../auditoria/entidades';
import { AbrirConta, ROTA_ABRIR_CONTA } from './AbrirConta';
import { hojeLocal } from './contas-comum';
import { FormularioContaPagar, FormularioContaReceber } from './FormularioConta';
import {
  faltaParaOTotal,
  juntarGeradas,
  liquidoDaLinha,
  linhaVazia,
  somaDosValores,
  aplicarCodigo,
  errosDaLinha,
} from './GradeParcelas';
import { ListaContasPagar, renegociavel } from './ListaContas';

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-${n.toString().padStart(12, '0')}`;
const LOJA_1 = '01928f3a-0000-7000-8000-0000000000b1';
const LOJAS = [{ id: LOJA_1, codigo: 1, nome: 'Loja Centro', ativa: true }];
const PAGAR = [
  'contas_pagar.ver',
  'contas_pagar.criar',
  'contas_pagar.editar',
  'contas_pagar.excluir',
  'contas_pagar.baixar',
  'contas_pagar.estornar',
  'contas_pagar.exportar',
];
/** A linha digitável de teste (o fator de 2027-01-15 e o valor 1.234,56; o banco 999 inventado). */
const LINHA_1234_56 = '99990000040000000123045678901237116920000123456';

const CONTA = id(1);
const PESSOA = id(2);
const PLANO = id(3);

const OPCOES: OpcoesContas = {
  planos: [
    {
      id: PLANO,
      codigo: '2.01.001',
      nome: 'Aluguel',
      tipo: 'despesa',
      natureza: 'analitica',
      paiId: null,
      ativo: true,
      lojaIds: [],
    },
  ],
  formas: [{ id: id(4), descricao: 'Boleto', tipoForma: 'boleto', ativa: true }],
  contasCorrentes: [{ id: id(5), descricao: 'Banco X', lojaId: null, ativa: true }],
} as OpcoesContas;

const linha = (extra: Partial<ParcelaContaLinha> = {}): ParcelaContaLinha => ({
  parcelaId: id(10),
  contaId: CONTA,
  contaCodigo: 7,
  origem: 'manual',
  pessoaId: PESSOA,
  pessoaNome: 'FORNECEDOR TESTE',
  descricao: 'Aluguel de dezembro',
  documento: null,
  planoContasId: PLANO,
  planoContasCodigo: '2.01.001',
  planoContasNome: 'Aluguel',
  numero: 2,
  quantidadeParcelas: 5,
  vencimento: '2026-12-10',
  valorLiquido: '1234.56',
  valorPago: '0.00',
  saldo: '1234.56',
  situacao: 'em_aberto',
  situacaoExibida: 'atrasada',
  dataPagamento: null,
  lojaId: LOJA_1,
  lojaNome: 'Loja Centro',
  formaPagamentoId: null,
  formaPagamentoDescricao: null,
  vendaId: null,
  vendaNumeroExibicao: null,
  codigoBarrasPix: null,
  versao: 1,
  ...extra,
});

const LISTAGEM: ListagemContas = {
  itens: [linha()],
  total: 1,
  pagina: 1,
  tamanho: 50,
  totais: { quantidade: 1, total: '1234.56', pago: '0.00', saldo: '1234.56' },
  vencimento: null,
};

const baixa = (extra: Partial<BaixaParcelaDetalhe> = {}): BaixaParcelaDetalhe => ({
  id: id(30),
  dataPagamento: '2026-12-05',
  valorPago: '100.00',
  juros: '0.00',
  multa: '0.00',
  desconto: '0.00',
  valorAbatido: '100.00',
  contaCorrenteId: id(5),
  contaCorrenteDescricao: 'Banco X',
  formaPagamentoId: null,
  formaPagamentoDescricao: null,
  origem: 'manual',
  observacao: null,
  estornoDeId: null,
  estornada: false,
  estornadaEm: null,
  motivoEstorno: null,
  automatica: false,
  criadoEm: '2026-12-05T12:00:00.000Z',
  usuarioNome: 'MARIA SILVA',
  ...extra,
});

const parcela = (extra: Partial<ParcelaContaDetalhe> = {}): ParcelaContaDetalhe => ({
  id: id(20),
  versao: 1,
  numero: 1,
  quantidadeParcelas: 2,
  vencimento: '2026-12-05',
  valor: '100.00',
  acrescimo: '0.00',
  desconto: '0.00',
  valorLiquido: '100.00',
  valorPago: '0.00',
  saldo: '100.00',
  situacao: 'em_aberto',
  situacaoExibida: 'em_aberto',
  dataPagamento: null,
  formaPagamentoId: null,
  codigoBarrasPix: null,
  observacao: null,
  canceladaEm: null,
  motivoCancelamento: null,
  renegociadaEmContaId: null,
  renegociadaEmContaCodigo: null,
  comBaixa: false,
  baixas: [],
  ...extra,
});

const detalhe = (extra: Partial<ContaFinanceiraDetalhe> = {}): ContaFinanceiraDetalhe => ({
  id: CONTA,
  codigo: 7,
  tipo: 'pagar',
  origem: 'manual',
  origemId: null,
  pessoaId: PESSOA,
  pessoaNome: 'FORNECEDOR TESTE',
  descricao: 'Aluguel de dezembro',
  documento: null,
  lojaId: LOJA_1,
  lojaNome: 'Loja Centro',
  planoContasId: PLANO,
  planoContasCodigo: '2.01.001',
  planoContasNome: 'Aluguel',
  dataLancamento: '2026-12-01',
  competencia: '2026-12-01',
  formaPagamentoId: null,
  formaPagamentoDescricao: null,
  contaCorrentePrevistaId: null,
  taxaPct: null,
  diasRecebimento: null,
  valorTotal: '200.00',
  vendaId: null,
  vendaNumeroExibicao: null,
  cobrancaRecorrenteId: null,
  observacoes: null,
  parcelas: [
    parcela({
      valorPago: '100.00',
      saldo: '0.00',
      situacao: 'quitada',
      situacaoExibida: 'quitada',
      dataPagamento: '2026-12-05',
      comBaixa: true,
      baixas: [baixa()],
    }),
    parcela({ id: id(21), numero: 2, vencimento: '2026-12-20', situacaoExibida: 'atrasada' }),
  ],
  renegociadas: [],
  anexos: [],
  edicao: { valores: true, pessoaLoja: true, excluir: true, cancelar: true },
  versao: 3,
  criadoEm: '2026-12-01T12:00:00.000Z',
  atualizadoEm: '2026-12-05T12:00:00.000Z',
  atualizadoPorNome: 'MARIA SILVA',
  ...extra,
});

type Pedido = { url: URL; metodo: string; corpo: unknown };

function api(
  permissoes: string[],
  extras: Array<(p: Pedido) => { status?: number; corpo?: unknown } | undefined> = [],
) {
  return simularApi(
    ...rotasSessao({ permissoes, lojas: LOJAS, todasLojas: true }),
    ...extras,
    ({ url }) => (url.pathname.endsWith('/opcoes') ? { corpo: OPCOES } : undefined),
    ({ url }) =>
      url.pathname === '/api/contas-pagar' || url.pathname === '/api/contas-receber'
        ? { corpo: LISTAGEM }
        : undefined,
  );
}

describe('a grade de parcelas: as contas em decimal (ERP 14.2, 14.5)', () => {
  it('soma os valores sem erro de ponto flutuante e mostra a falta para o total', () => {
    const linhas = [
      { ...linhaVazia('10/01/2027'), valor: '0,10' },
      { ...linhaVazia('10/02/2027'), valor: '0,20' },
    ];
    expect(somaDosValores(linhas)).toBe('0.30');
    expect(faltaParaOTotal(linhas, '0.30')).toBe('0.00');
    expect(faltaParaOTotal(linhas, '1.00')).toBe('0.70');
    expect(faltaParaOTotal(linhas, '0.10')).toBe('-0.20');
    expect(faltaParaOTotal(linhas, null)).toBeNull();
    expect(liquidoDaLinha({ valor: '1.234,56', acrescimo: '0,44', desconto: '' })).toBe('1235.00');
    expect(liquidoDaLinha({ valor: 'abc', acrescimo: '', desconto: '' })).toBeNull();
  });

  it('confere a linha: vencimento, valor maior que zero e o desconto que passa do valor', () => {
    const e = errosDaLinha({ ...linhaVazia('31/02/2027'), valor: '0', desconto: '5' });
    expect(e.vencimento).toMatch(/Data inválida/);
    expect(e.valor).toMatch(/maior que zero/);
    expect(e.desconto).toMatch(/passa do valor/);
    // A fixa (com baixa) volta como veio: não se confere.
    expect(errosDaLinha({ ...linhaVazia(''), fixa: true })).toEqual({});
  });

  it('o código de barras preenche o valor vazio e não troca o digitado', () => {
    const hoje = '2026-12-30';
    const vazia = aplicarCodigo(linhaVazia(''), LINHA_1234_56, hoje, true);
    expect(vazia.valor).toBe('1234,56');
    expect(vazia.vencimento).toBe('15/01/2027');
    const digitada = aplicarCodigo(
      { ...linhaVazia('20/01/2027'), valor: '1.000,00' },
      LINHA_1234_56,
      hoje,
      true,
    );
    expect(digitada.valor).toBe('1.000,00');
    expect(digitada.vencimento).toBe('20/01/2027');
    // A origem automática não deixa mudar o valor: o código só fica guardado.
    expect(aplicarCodigo(linhaVazia('20/01/2027'), LINHA_1234_56, hoje, false).valor).toBe('');
  });

  it('as geradas não tiram a parcela fixa do lugar: ficam as linhas até a última fixa', () => {
    const aberta1 = { ...linhaVazia('05/12/2026'), valor: '100,00', posicao: 0 };
    const fixa = { ...linhaVazia('20/12/2026'), valor: '100,00', fixa: true, posicao: 1 };
    const aberta3 = { ...linhaVazia('05/01/2027'), valor: '100,00', posicao: 2 };
    const geradas = [linhaVazia('10/02/2027'), linhaVazia('10/03/2027')];
    // A fixa no meio (a 1 e a 3 em aberto): a 1 fica antes dela, a 3 é trocada pelas geradas.
    const meio = juntarGeradas([aberta1, fixa, aberta3], geradas);
    expect(meio.linhas.map((l) => l.chave)).toEqual([
      aberta1.chave,
      fixa.chave,
      ...geradas.map((g) => g.chave),
    ]);
    expect(meio.linhas.findIndex((l) => l.chave === fixa.chave)).toBe(fixa.posicao);
    expect(meio).toMatchObject({ mantidas: 2, abertasMantidas: 1 });
    // A fixa no começo: as em aberto depois dela saem todas, sem aviso.
    expect(juntarGeradas([{ ...fixa, posicao: 0 }, aberta3], geradas)).toMatchObject({
      mantidas: 1,
      abertasMantidas: 0,
    });
    // Sem fixa: as geradas trocam tudo.
    const sem = juntarGeradas([aberta1, aberta3], geradas);
    expect(sem.linhas).toEqual(geradas);
    expect(sem).toMatchObject({ mantidas: 0, abertasMantidas: 0 });
  });
});

describe('<ListaContasPagar> (ERP 14.2)', () => {
  it('os filtros padrão vão à API; a linha com "2/5", a Atrasada e os totais do rodapé', async () => {
    const { chamadas } = api(PAGAR);
    renderizarComSessao(<ListaContasPagar />, '/financeiro/contas-pagar');
    const tabela = await screen.findByRole('table');
    const tr = (await within(tabela).findByText('FORNECEDOR TESTE')).closest('tr')!;
    expect(tr).toHaveTextContent('2/5');
    expect(tr).toHaveTextContent('Atrasada');
    expect(tr).toHaveTextContent('R$ 1.234,56');
    expect(screen.getByTestId('totais-contas')).toHaveTextContent(/Saldo:\s*R\$\s?1\.234,56/);
    const pedido = chamadas.find((c) => c.url.pathname === '/api/contas-pagar')!;
    const mes = mesDaData(hojeLocal());
    expect(pedido.url.searchParams.get('situacoes')).toBe(SITUACOES_FILTRO_PADRAO.join(','));
    expect(pedido.url.searchParams.get('vencimentoInicial')).toBe(mes.inicio);
    expect(pedido.url.searchParams.get('vencimentoFinal')).toBe(mes.fim);
    expect(pedido.url.searchParams.get('todosVencimentos')).toBeNull();
    expect(screen.getByRole('link', { name: /Nova conta/ })).toHaveAttribute(
      'href',
      '/financeiro/contas-pagar/novo',
    );
  });

  it('a Situação e o Vencimento apagados na URL viram "todas" e "todos os vencimentos"', async () => {
    const { chamadas } = api(PAGAR);
    renderizarComSessao(
      <ListaContasPagar />,
      '/financeiro/contas-pagar?situacoes=&vencimentoInicial=&vencimentoFinal=',
    );
    await screen.findByText('FORNECEDOR TESTE');
    const pedido = chamadas.find((c) => c.url.pathname === '/api/contas-pagar')!;
    expect(pedido.url.searchParams.get('situacoes')).toBe('todas');
    expect(pedido.url.searchParams.get('todosVencimentos')).toBe('true');
    expect(pedido.url.searchParams.get('vencimentoInicial')).toBeNull();
  });

  it('a Situação escolhida na URL vai como está', async () => {
    const { chamadas } = api(PAGAR);
    renderizarComSessao(<ListaContasPagar />, '/financeiro/contas-pagar?situacoes=atrasada');
    await screen.findByText('FORNECEDOR TESTE');
    const pedido = chamadas.find((c) => c.url.pathname === '/api/contas-pagar')!;
    expect(pedido.url.searchParams.get('situacoes')).toBe('atrasada');
  });

  it('a seleção abre o Quitar selecionadas; só com ver, sem seleção e sem Nova conta', async () => {
    const u = userEvent.setup();
    api(PAGAR);
    const { unmount } = renderizarComSessao(<ListaContasPagar />, '/financeiro/contas-pagar');
    await screen.findByText('FORNECEDOR TESTE');
    await u.click(screen.getByRole('checkbox', { name: 'Selecionar a linha' }));
    expect(await screen.findByRole('button', { name: 'Quitar selecionadas (1)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Renegociar' })).toBeEnabled();
    unmount();
    vi.unstubAllGlobals();

    api(['contas_pagar.ver']);
    renderizarComSessao(<ListaContasPagar />, '/financeiro/contas-pagar');
    await screen.findByText('FORNECEDOR TESTE');
    expect(screen.queryByRole('checkbox', { name: 'Selecionar a linha' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Nova conta/ })).not.toBeInTheDocument();
  });

  it('o Renegociar só habilita com as parcelas de uma só pessoa, e com pessoa', async () => {
    expect(renegociavel([{ pessoaId: PESSOA }, { pessoaId: PESSOA }])).toBe(true);
    expect(renegociavel([{ pessoaId: PESSOA }, { pessoaId: id(9) }])).toBe(false);
    // As do caixa ou da integração sem pessoa: a API recusaria (PESSOAS_DIFERENTES).
    expect(renegociavel([{ pessoaId: null }, { pessoaId: null }])).toBe(false);
    expect(renegociavel([{ pessoaId: PESSOA }, { pessoaId: null }])).toBe(false);

    const u = userEvent.setup();
    const semPessoa: ListagemContas = {
      ...LISTAGEM,
      itens: [
        linha({ pessoaId: null, pessoaNome: null, origem: 'sessao_caixa' }),
        linha({ parcelaId: id(11), pessoaId: null, pessoaNome: null, origem: 'sessao_caixa', numero: 3 }),
      ],
      total: 2,
    };
    api(PAGAR, [({ url }) => (url.pathname === '/api/contas-pagar' ? { corpo: semPessoa } : undefined)]);
    renderizarComSessao(<ListaContasPagar />, '/financeiro/contas-pagar');
    const marcas = await screen.findAllByRole('checkbox', { name: 'Selecionar a linha' });
    expect(marcas).toHaveLength(2);
    for (const c of marcas) await u.click(c);
    expect(await screen.findByRole('button', { name: 'Quitar selecionadas (2)' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Renegociar' })).toBeDisabled();
  });
});

describe('<FormularioContaPagar> – a conta nova (ERP 14.2, 14.5)', () => {
  it('a soma que não fecha com o total gerado aparece em vermelho e a gravação espera', async () => {
    const u = userEvent.setup();
    const { chamadas } = api(PAGAR);
    renderizarComSessao(
      <FormularioContaPagar />,
      '/financeiro/contas-pagar/novo',
      '/financeiro/contas-pagar/novo',
    );
    await u.click(await screen.findByRole('checkbox', { name: 'Lançar múltiplas parcelas' }));
    const qtd = screen.getByRole('textbox', { name: 'Quantidade' });
    await u.clear(qtd);
    await u.type(qtd, '3');
    await u.type(screen.getByRole('textbox', { name: 'Valor total' }), '100,00');
    await u.click(screen.getByRole('button', { name: 'Gerar parcelas' }));
    // 100 em 3: a sobra do centavo na primeira (33,34 + 33,33 + 33,33).
    const valor1 = await screen.findByRole('textbox', { name: 'Valor da linha 1' });
    expect(valor1).toHaveValue('33,34');
    expect(screen.getByRole('textbox', { name: 'Valor da linha 3' })).toHaveValue('33,33');
    expect(screen.getByTestId('soma-parcelas')).toHaveTextContent(/Soma das parcelas:\s*R\$\s?100,00/);
    expect(within(screen.getByTestId('soma-parcelas')).queryByRole('alert')).not.toBeInTheDocument();

    await u.clear(valor1);
    await u.type(valor1, '30,00');
    expect(within(screen.getByTestId('soma-parcelas')).getByRole('alert')).toHaveTextContent(
      /Falta R\$\s?3,34/,
    );
    await u.click(screen.getByRole('button', { name: /Salvar/ }));
    await waitFor(() => expect(screen.getByText(/A soma das parcelas não fecha/)).toBeInTheDocument());
    expect(chamadas.some((c) => c.metodo === 'POST' && c.url.pathname === '/api/contas-pagar')).toBe(false);
  }, 30_000);

  it('o código de barras preenche o valor e o vencimento vazios e avisa o valor divergente', async () => {
    const u = userEvent.setup();
    api(PAGAR);
    renderizarComSessao(
      <FormularioContaPagar />,
      '/financeiro/contas-pagar/novo',
      '/financeiro/contas-pagar/novo',
    );
    const codigo = await screen.findByRole('textbox', { name: 'Código de barras/PIX da linha 1' });
    // A parcela única da conta nova abre com o vencimento vazio: o do boleto entra nele (ERP 14.5).
    const vencimento = screen.getByRole('textbox', { name: 'Vencimento da linha 1' });
    expect(vencimento).toHaveValue('');
    await u.click(codigo);
    await u.paste(LINHA_1234_56);
    const valor = screen.getByRole('textbox', { name: 'Valor da linha 1' });
    expect(valor).toHaveValue('1234,56');
    expect(vencimento).toHaveValue('15/01/2027');
    // Sem o aviso de vencimento divergente (o de hoje no lugar do boleto).
    expect(screen.queryByText(/o vencimento do boleto é/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copiar o código de barras/PIX' })).toBeInTheDocument();

    await u.clear(valor);
    await u.type(valor, '1000');
    expect(
      await screen.findByText(/o valor do código é 1234\.56 e o da parcela, 1000\.00/),
    ).toBeInTheDocument();
  }, 30_000);
});

describe('<FormularioContaPagar> – a conta gravada (ERP 14.2, 14.4)', () => {
  const montar = (permissoes: string[], conta = detalhe()) => {
    api(permissoes, [
      ({ url, metodo }) =>
        metodo === 'GET' && url.pathname === `/api/contas-pagar/${CONTA}` ? { corpo: conta } : undefined,
    ]);
    renderizarComSessao(
      <FormularioContaPagar />,
      `/financeiro/contas-pagar/${CONTA}/parcelas`,
      '/financeiro/contas-pagar/:id/:aba?',
    );
  };

  it('com todas as permissões: Baixar e Cancelar na aberta, Estornar e Imprimir recibo na baixa', async () => {
    montar(PAGAR);
    const tabela = await screen.findByTestId('parcelas-conta');
    const linhas = within(tabela).getAllByRole('row');
    const aberta = linhas.find((l) => l.textContent?.startsWith('2/2'))!;
    expect(aberta).toHaveTextContent('Atrasada');
    expect(within(aberta).getByRole('button', { name: 'Baixar' })).toBeInTheDocument();
    expect(within(aberta).getByRole('button', { name: 'Cancelar parcela' })).toBeInTheDocument();
    const quitada = linhas.find((l) => l.textContent?.startsWith('1/2'))!;
    expect(within(quitada).queryByRole('button', { name: 'Baixar' })).not.toBeInTheDocument();
    expect(within(tabela).getByRole('button', { name: 'Estornar baixa' })).toBeInTheDocument();
    expect(within(tabela).getByRole('button', { name: 'Imprimir recibo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Renegociar' })).toBeInTheDocument();
    // A parcela com baixa trava o Excluir da conta.
    expect(screen.queryByRole('button', { name: /Excluir/ })).not.toBeInTheDocument();
  });

  it('gerar parcelas com a fixa no meio: a fixa fica na posição dela e as geradas entram depois', async () => {
    const u = userEvent.setup();
    const conta = detalhe({
      parcelas: [
        parcela({ quantidadeParcelas: 3 }),
        parcela({
          id: id(21),
          numero: 2,
          quantidadeParcelas: 3,
          vencimento: '2026-12-20',
          valorPago: '100.00',
          saldo: '0.00',
          situacao: 'quitada',
          situacaoExibida: 'quitada',
          comBaixa: true,
          baixas: [baixa()],
        }),
        parcela({ id: id(22), numero: 3, quantidadeParcelas: 3, vencimento: '2027-01-05' }),
      ],
      valorTotal: '300.00',
    });
    const { chamadas } = api(PAGAR, [
      ({ url }) => (url.pathname === `/api/contas-pagar/${CONTA}` ? { corpo: conta } : undefined),
    ]);
    renderizarComSessao(
      <FormularioContaPagar />,
      `/financeiro/contas-pagar/${CONTA}`,
      '/financeiro/contas-pagar/:id/:aba?',
    );
    expect(await screen.findByRole('textbox', { name: 'Valor da linha 3' })).toHaveValue('100,00');
    await u.click(screen.getByRole('checkbox', { name: 'Lançar múltiplas parcelas' }));
    await u.type(screen.getByRole('textbox', { name: 'Valor total' }), '50,00');
    await u.click(screen.getByRole('button', { name: 'Gerar parcelas' }));

    expect(await screen.findByText(/As parcelas até a 2 ficam como estão/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Valor da linha 1' })).toHaveValue('100,00');
    const fixa = screen.getByRole('textbox', { name: 'Valor da linha 2' });
    expect(fixa).toHaveValue('100,00');
    expect(fixa).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Valor da linha 3' })).toHaveValue('25,00');
    expect(screen.getByRole('textbox', { name: 'Valor da linha 4' })).toHaveValue('25,00');
    expect(screen.queryByRole('textbox', { name: 'Valor da linha 5' })).not.toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: /Salvar/ }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    const corpo = chamadas.find((c) => c.metodo === 'PUT')!.corpo as {
      parcelas: Array<{ vencimento: string; valor: string }>;
    };
    // A API casa pela posição: a parcela 2 (com baixa) vai na posição 2, como estava.
    expect(corpo.parcelas).toHaveLength(4);
    expect(corpo.parcelas[1]).toMatchObject({ vencimento: '2026-12-20', valor: '100.00' });
  }, 30_000);

  it('a duplicidade provável pergunta e grava de novo com a confirmação', async () => {
    const u = userEvent.setup();
    const puts: unknown[] = [];
    api(PAGAR, [
      ({ url, metodo, corpo }) => {
        if (url.pathname !== `/api/contas-pagar/${CONTA}`) return undefined;
        if (metodo !== 'PUT') return { corpo: detalhe() };
        puts.push(corpo);
        return puts.length === 1
          ? {
              status: 409,
              corpo: {
                codigo: 'CONFLITO',
                mensagem:
                  'Já existe a conta 5 (Aluguel) com a mesma pessoa, o mesmo documento e o mesmo valor: confirme para lançar mesmo assim.',
                detalhes: { codigo: 'DUPLICIDADE_PROVAVEL', contaId: id(8), contaCodigo: 5 },
              },
            }
          : { corpo: detalhe({ documento: 'NF 123', versao: 4 }) };
      },
    ]);
    renderizarComSessao(
      <FormularioContaPagar />,
      `/financeiro/contas-pagar/${CONTA}`,
      '/financeiro/contas-pagar/:id/:aba?',
    );
    await u.type(await screen.findByRole('textbox', { name: 'Nº documento' }), 'NF 123');
    await u.click(screen.getByRole('button', { name: /Salvar/ }));
    const modal = await screen.findByRole('dialog', { name: 'Conta parecida já lançada' });
    expect(within(modal).getByText(/Já existe a conta 5/)).toBeInTheDocument();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ documento: 'NF 123', confirmarDuplicidade: false });

    await u.click(within(modal).getByRole('button', { name: 'Lançar mesmo assim' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toMatchObject({ documento: 'NF 123', confirmarDuplicidade: true });
    expect(await screen.findByText('Registro gravado')).toBeInTheDocument();
    // Uma pergunta só: a gravação confirmada não abre o modal de novo.
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Conta parecida já lançada' })).not.toBeInTheDocument(),
    );
    expect(puts).toHaveLength(2);
  }, 30_000);

  it('sem baixar, estornar e excluir: os botões somem (o recibo fica)', async () => {
    montar(['contas_pagar.ver', 'contas_pagar.editar']);
    const tabela = await screen.findByTestId('parcelas-conta');
    expect(within(tabela).queryByRole('button', { name: 'Baixar' })).not.toBeInTheDocument();
    expect(within(tabela).queryByRole('button', { name: 'Cancelar parcela' })).not.toBeInTheDocument();
    expect(within(tabela).queryByRole('button', { name: 'Estornar baixa' })).not.toBeInTheDocument();
    expect(within(tabela).getByRole('button', { name: 'Imprimir recibo' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Renegociar' })).not.toBeInTheDocument();
  });

  it('a baixa automática da integração e a estornada não se estornam pela tela', async () => {
    montar(
      PAGAR,
      detalhe({
        parcelas: [
          parcela({
            situacao: 'quitada',
            situacaoExibida: 'quitada',
            comBaixa: true,
            baixas: [
              baixa({ automatica: true, origem: 'venda' }),
              baixa({ id: id(31), estornada: true }),
              baixa({ id: id(32), estornoDeId: id(31), valorPago: '-100.00' }),
            ],
          }),
        ],
      }),
    );
    const tabela = await screen.findByTestId('parcelas-conta');
    expect(within(tabela).queryByRole('button', { name: 'Estornar baixa' })).not.toBeInTheDocument();
    // O recibo da baixa e da estornada (não do estorno).
    expect(within(tabela).getAllByRole('button', { name: 'Imprimir recibo' })).toHaveLength(2);
  });
});

describe('<FormularioContaReceber> – a origem automática (ERP 14.2 "Origem automática", 14.3)', () => {
  it('a conta da venda trava pessoa, loja e valores e mostra a venda com link', async () => {
    api(
      ['contas_receber.ver', 'contas_receber.editar', 'vendas.ver'],
      [
        ({ url, metodo }) =>
          metodo === 'GET' && url.pathname === `/api/contas-receber/${CONTA}`
            ? {
                corpo: detalhe({
                  tipo: 'receber',
                  origem: 'venda',
                  vendaId: id(40),
                  vendaNumeroExibicao: '1-0001-000123',
                  edicao: { valores: false, pessoaLoja: false, excluir: false, cancelar: true },
                  parcelas: [parcela()],
                  valorTotal: '100.00',
                }),
              }
            : undefined,
      ],
    );
    renderizarComSessao(
      <FormularioContaReceber />,
      `/financeiro/contas-receber/${CONTA}`,
      '/financeiro/contas-receber/:id/:aba?',
    );
    expect(await screen.findByText(/Conta de origem automática \(Venda\)/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '1-0001-000123' })).toHaveAttribute('href', `/vendas/${id(40)}`);
    expect(screen.getByRole('textbox', { name: /^Descrição/ })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Valor da linha 1' })).toBeDisabled();
    // O vencimento e a observação da parcela continuam mudando.
    expect(screen.getByRole('textbox', { name: 'Vencimento da linha 1' })).toBeEnabled();
    // O receber não tem o código de barras/PIX de pagamento (é a cobrança, P6).
    expect(screen.queryByRole('textbox', { name: /Código de barras\/PIX/ })).not.toBeInTheDocument();
  });
});

describe('a recorrência mensal no formulário da conta (ERP 14.2, 14.3.1; F4-B10)', () => {
  it('a conta nova oferece "Criar cobranças mensais" com contas_receber.criar, e o modal abre', async () => {
    const u = userEvent.setup();
    api(['contas_receber.ver', 'contas_receber.criar']);
    renderizarComSessao(
      <FormularioContaReceber />,
      '/financeiro/contas-receber/novo',
      '/financeiro/contas-receber/novo',
    );
    await u.click(await screen.findByRole('button', { name: 'Criar cobranças mensais' }));
    expect(await screen.findByRole('checkbox', { name: 'Enviar cobrança automaticamente' })).toBeDisabled();
  });

  it('o modal abre com o que foi digitado na conta e, gravado, volta à lista sem gravar a conta à parte', async () => {
    const u = userEvent.setup();
    const RECEITA = id(6);
    const COBRANCA = id(60);
    const { chamadas, router } = (() => {
      const r = api(
        ['contas_receber.ver', 'contas_receber.criar', 'pessoas.ver'],
        [
          ({ url }) =>
            url.pathname === '/api/contas-receber/opcoes'
              ? {
                  corpo: {
                    ...OPCOES,
                    planos: [
                      ...OPCOES.planos,
                      {
                        ...OPCOES.planos[0]!,
                        id: RECEITA,
                        codigo: '1.01.001',
                        nome: 'Mensalidades',
                        tipo: 'receita',
                      },
                    ],
                  },
                }
              : undefined,
          ({ url }) =>
            url.pathname === '/api/pessoas'
              ? {
                  corpo: {
                    itens: [
                      {
                        id: PESSOA,
                        codigo: 12,
                        tipo: 'PF',
                        nome: 'CLIENTE DA MENSALIDADE',
                        apelido: null,
                        cpfCnpj: null,
                        ativa: true,
                      },
                    ],
                    total: 1,
                    pagina: 1,
                    tamanho: 20,
                  },
                }
              : undefined,
          ({ url, metodo }) =>
            metodo === 'POST' && url.pathname === '/api/contas-receber/cobrancas-recorrentes'
              ? { status: 201, corpo: { cobranca: { id: COBRANCA }, contas: 12, ignoradas: 0, geradas: 0 } }
              : undefined,
        ],
      );
      const t = renderizarComSessao(
        <FormularioContaReceber />,
        '/financeiro/contas-receber/novo',
        '/financeiro/contas-receber/novo',
      );
      return { chamadas: r.chamadas, router: t.router };
    })();
    await u.type(await screen.findByRole('combobox', { name: /^Cliente/ }), 'CLI');
    await u.click(await screen.findByRole('option', { name: /CLIENTE DA MENSALIDADE/, hidden: true }));
    await u.type(screen.getByRole('textbox', { name: /^Descrição/ }), 'Aluguel sala 2');
    await u.click(screen.getByRole('combobox', { name: /^Plano de contas/ }));
    await u.click(await screen.findByRole('option', { name: '1.01.001 - Mensalidades', hidden: true }));
    await u.type(screen.getByRole('textbox', { name: 'Valor da linha 1' }), '1.500,00');
    await u.type(screen.getByRole('textbox', { name: 'Vencimento da linha 1' }), '25/01/2027');

    await u.click(screen.getByRole('button', { name: 'Criar cobranças mensais' }));
    const modal = await screen.findByRole('dialog');
    expect(within(modal).getByRole('textbox', { name: /^Descrição/ })).toHaveValue(
      'Aluguel sala 2 {{mes}}/{{ano}}',
    );
    expect(within(modal).getByRole('textbox', { name: /^Valor/ })).toHaveValue('1.500,00');
    expect(within(modal).getByRole('textbox', { name: /Dia do vencimento/ })).toHaveValue('25');
    expect(within(modal).getByRole('combobox', { name: /^Cliente/ })).toHaveValue(
      '12 - CLIENTE DA MENSALIDADE',
    );

    await u.click(within(modal).getByRole('button', { name: 'Criar cobranças mensais' }));
    // Sem o "Descartar alterações?": a conta digitada virou a recorrência.
    await waitFor(() => expect(router.state.location.pathname).toBe('/financeiro/contas-receber'));
    expect(screen.queryByText('Descartar alterações?')).not.toBeInTheDocument();
    const recorrencia = chamadas.find(
      (c) => c.metodo === 'POST' && c.url.pathname === '/api/contas-receber/cobrancas-recorrentes',
    );
    expect(recorrencia?.corpo).toMatchObject({
      pessoaId: PESSOA,
      descricaoModelo: 'Aluguel sala 2 {{mes}}/{{ano}}',
      valor: '1500.00',
      diaVencimento: 25,
      planoContasId: RECEITA,
      lojaId: LOJA_1,
    });
    // As contas nasceram da recorrência: a conta digitada não vai à API (o primeiro mês não duplica).
    expect(chamadas.some((c) => c.metodo === 'POST' && c.url.pathname === '/api/contas-receber')).toBe(false);
  }, 30_000);

  it('a conta da recorrência: Alterar valor com editar; Encerrar também pede excluir', async () => {
    const recorrente = () => [
      ({ url, metodo }: Pedido) =>
        metodo === 'GET' && url.pathname === `/api/contas-pagar/${CONTA}`
          ? {
              corpo: detalhe({
                origem: 'recorrencia',
                origemId: id(50),
                cobrancaRecorrenteId: id(50),
                parcelas: [parcela()],
                valorTotal: '100.00',
              }),
            }
          : undefined,
    ];
    api(['contas_pagar.ver', 'contas_pagar.criar', 'contas_pagar.editar'], recorrente());
    const { unmount } = renderizarComSessao(
      <FormularioContaPagar />,
      `/financeiro/contas-pagar/${CONTA}`,
      '/financeiro/contas-pagar/:id/:aba?',
    );
    expect(await screen.findByRole('button', { name: 'Alterar valor da recorrência' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Encerrar recorrência' })).not.toBeInTheDocument();
    // A conta gravada não cria outra recorrência.
    expect(screen.queryByRole('button', { name: 'Repetir mensalmente' })).not.toBeInTheDocument();
    unmount();
    vi.unstubAllGlobals();

    api(PAGAR, recorrente());
    renderizarComSessao(
      <FormularioContaPagar />,
      `/financeiro/contas-pagar/${CONTA}`,
      '/financeiro/contas-pagar/:id/:aba?',
    );
    expect(await screen.findByRole('button', { name: 'Encerrar recorrência' })).toBeInTheDocument();
  });
});

describe('o link "Registro" da Auditoria (contas_financeiras, os dois tipos)', () => {
  it('a rota vale com a permissão de ver qualquer um dos dois tipos', () => {
    expect(FORMULARIOS_AUDITORIA.contas_financeiras?.rota).toBe(ROTA_ABRIR_CONTA);
    const destino = `${ROTA_ABRIR_CONTA}/${CONTA}`;
    expect(rotaDoRegistro('contas_financeiras', CONTA, (p) => p === 'contas_receber.ver')).toBe(destino);
    expect(rotaDoRegistro('contas_financeiras', CONTA, (p) => p === 'contas_pagar.ver')).toBe(destino);
    expect(rotaDoRegistro('contas_financeiras', CONTA, () => false)).toBeNull();
    expect(rotaDoRegistro('contas_financeiras', null, () => true)).toBeNull();
  });

  /** A rota da Auditoria abre o `AbrirConta`; as dos formulários só mostram o endereço a que ele levou. */
  function Destino() {
    const { secao } = useParams();
    const { pathname } = useLocation();
    return secao === 'contas' ? <AbrirConta /> : <p>destino {pathname}</p>;
  }
  const abrir = (permissoes: string[], status: { pagar: number; receber: number }) => {
    const r = api(permissoes, [
      ({ url }) =>
        url.pathname === `/api/contas-pagar/${CONTA}`
          ? status.pagar === 200
            ? { corpo: detalhe() }
            : { status: status.pagar, corpo: { codigo: 'ERRO', mensagem: 'Sem acesso' } }
          : url.pathname === `/api/contas-receber/${CONTA}`
            ? status.receber === 200
              ? { corpo: detalhe({ tipo: 'receber' }) }
              : { status: status.receber, corpo: { codigo: 'NAO_ENCONTRADO', mensagem: 'Não encontrado' } }
            : undefined,
    ]);
    renderizarComSessao(<Destino />, `${ROTA_ABRIR_CONTA}/${CONTA}`, '/financeiro/:secao/:id');
    const pedidos = (tipo: string) =>
      r.chamadas.filter((c) => c.url.pathname === `/api/contas-${tipo}/${CONTA}`).length;
    return { pedidos };
  };

  it('o pagar responde 404: tenta o receber e abre o formulário dele', async () => {
    const { pedidos } = abrir(['contas_pagar.ver', 'contas_receber.ver'], { pagar: 404, receber: 200 });
    expect(await screen.findByText(`destino /financeiro/contas-receber/${CONTA}`)).toBeInTheDocument();
    expect(pedidos('pagar')).toBe(1);
  });

  it('a conta a pagar abre direto, sem perguntar ao receber', async () => {
    const { pedidos } = abrir(['contas_pagar.ver', 'contas_receber.ver'], { pagar: 200, receber: 200 });
    expect(await screen.findByText(`destino /financeiro/contas-pagar/${CONTA}`)).toBeInTheDocument();
    expect(pedidos('receber')).toBe(0);
  });

  it('só com contas_receber.ver: pergunta só ao receber', async () => {
    const { pedidos } = abrir(['contas_receber.ver'], { pagar: 200, receber: 200 });
    expect(await screen.findByText(`destino /financeiro/contas-receber/${CONTA}`)).toBeInTheDocument();
    expect(pedidos('pagar')).toBe(0);
  });

  it('o 403 (a loja sem acesso) não é "outro tipo": não tenta o receber nem abre formulário', async () => {
    const { pedidos } = abrir(['contas_pagar.ver', 'contas_receber.ver'], { pagar: 403, receber: 200 });
    expect(await screen.findByText('Página não encontrada')).toBeInTheDocument();
    expect(pedidos('receber')).toBe(0);
    expect(screen.queryByText(/^destino /)).not.toBeInTheDocument();
  });
});
