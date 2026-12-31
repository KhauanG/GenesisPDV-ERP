/**
 * O modal da recorrência mensal (ERP 14.2, 14.3.1; F4-B10; README do ERP › decisão 143): a criação aproveita o que o
 * formulário da conta já tem, diz quantas contas nascem (ou os 3 meses à frente da indeterminada), manda o valor em
 * decimal e o término escolhido (o outro vai nulo), recusa o dia fora de 1 a 31 sem chamar a API e deixa o "Enviar
 * cobrança automaticamente" desabilitado (Fase 7); o pagar se chama "Repetir mensalmente"; a recorrência gravada muda o
 * valor a partir de um mês e encerra com o motivo, com a versão lida.
 */
import type { CobrancaRecorrenteDetalhe, OpcoesContas, RespostaCobrancaRecorrente } from '@genesis/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { hojeLocal } from './contas-comum';
import { ModalCobrancaMensal, type InicialCobranca, type ModoCobranca } from './ModalCobrancaMensal';

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-${n.toString().padStart(12, '0')}`;
const LOJA_1 = '01928f3a-0000-7000-8000-0000000000b1';
const LOJAS = [{ id: LOJA_1, codigo: 1, nome: 'Loja Centro', ativa: true }];
const PESSOA = id(1);
const RECEITA = id(2);
const DESPESA = id(3);
const CADERNETA = id(4);
const COBRANCA = id(5);

const OPCOES: OpcoesContas = {
  planos: [
    {
      id: RECEITA,
      codigo: '1.01.001',
      nome: 'Mensalidades',
      tipo: 'receita',
      natureza: 'analitica',
      paiId: null,
      ativo: true,
      lojaIds: [],
    },
    {
      id: DESPESA,
      codigo: '2.01.001',
      nome: 'Aluguel',
      tipo: 'despesa',
      natureza: 'analitica',
      paiId: null,
      ativo: true,
      lojaIds: [],
    },
  ],
  formas: [{ id: CADERNETA, descricao: 'Caderneta', tipoForma: 'crediario', ativa: true }],
  contasCorrentes: [],
} as OpcoesContas;

const INICIAL: InicialCobranca = {
  pessoaId: PESSOA,
  pessoa: {
    id: PESSOA,
    codigo: 12,
    tipo: 'PF',
    nome: 'CLIENTE TESTE',
    apelido: null,
    cpfCnpj: null,
    ativa: true,
    excluida: false,
  },
  descricao: 'Aluguel sala 2',
  valor: '1.500,00',
  diaVencimento: 31,
  lojaId: LOJA_1,
  planoContasId: RECEITA,
  formaPagamentoId: CADERNETA,
};

const DETALHE: CobrancaRecorrenteDetalhe = {
  id: COBRANCA,
  versao: 4,
  criadoEm: '2026-12-01T12:00:00.000Z',
  atualizadoEm: '2026-12-01T12:00:00.000Z',
  atualizadoPorNome: 'MARIA SILVA',
  tipo: 'receber',
  pessoaId: PESSOA,
  pessoaNome: 'CLIENTE TESTE',
  descricaoModelo: 'Mensalidade {{mes}}/{{ano}}',
  valor: '150.00',
  diaVencimento: 10,
  primeiroMes: '2027-01-01',
  terminoTipo: 'indeterminado',
  terminoMeses: null,
  terminoData: null,
  planoContasId: RECEITA,
  planoContasCodigo: '1.01.001',
  planoContasNome: 'Mensalidades',
  lojaId: LOJA_1,
  lojaNome: 'Loja Centro',
  formaPagamentoId: null,
  formaPagamentoDescricao: null,
  status: 'ativa',
  ultimaCompetenciaGerada: '2027-03-01',
  contas: [],
};

const RESPOSTA: RespostaCobrancaRecorrente = { cobranca: DETALHE, contas: 12, ignoradas: 0, geradas: 0 };

function montar(
  modo: ModoCobranca,
  tipo: 'pagar' | 'receber' = 'receber',
  detalhe: CobrancaRecorrenteDetalhe = DETALHE,
  inicial: Partial<InicialCobranca> = {},
  resposta: RespostaCobrancaRecorrente = RESPOSTA,
) {
  const aoFechar = vi.fn();
  const aoGravar = vi.fn();
  const base = tipo === 'pagar' ? '/api/contas-pagar' : '/api/contas-receber';
  const api = simularApi(
    ...rotasSessao({
      permissoes: [`contas_${tipo}.ver`, `contas_${tipo}.criar`, `contas_${tipo}.editar`],
      lojas: LOJAS,
      todasLojas: true,
    }),
    ({ url }) => (url.pathname === `${base}/opcoes` ? { corpo: OPCOES } : undefined),
    ({ url, metodo }) =>
      metodo === 'GET' && url.pathname === `${base}/cobrancas-recorrentes/${COBRANCA}`
        ? { corpo: detalhe }
        : undefined,
    ({ url, metodo }) =>
      metodo !== 'GET' && url.pathname.startsWith(`${base}/cobrancas-recorrentes`)
        ? { status: metodo === 'POST' && !url.pathname.endsWith('/encerrar') ? 201 : 200, corpo: resposta }
        : undefined,
  );
  const { unmount } = renderizarComSessao(
    <ModalCobrancaMensal
      tipo={tipo}
      modo={modo}
      inicial={{
        ...(tipo === 'receber' ? INICIAL : { ...INICIAL, planoContasId: DESPESA, formaPagamentoId: null }),
        ...inicial,
      }}
      cobrancaId={COBRANCA}
      aoFechar={aoFechar}
      aoGravar={aoGravar}
    />,
  );
  const gravacoes = () =>
    api.chamadas.filter((c) => c.metodo !== 'GET' && c.url.pathname.includes('/cobrancas-recorrentes'));
  return { ...api, aoFechar, aoGravar, gravacoes, unmount };
}

const campo = (nome: string | RegExp) => screen.getByRole('textbox', { name: nome });
/** O campo de mês ou de data (o jsdom não dá papel de textbox a eles): o valor vai inteiro, como o navegador entrega. */
const preencher = (rotulo: string, valor: string) =>
  fireEvent.change(screen.getByLabelText(rotulo, { exact: false }), { target: { value: valor } });

describe('<ModalCobrancaMensal> criar (F4-B10)', () => {
  it('o pronto: 12 meses aproveitando a conta digitada, o valor em decimal e o término certo', async () => {
    const u = userEvent.setup();
    const { gravacoes, aoGravar, aoFechar } = montar('criar');
    expect(await screen.findByText('Criar cobranças mensais', { selector: 'h2' })).toBeInTheDocument();
    // A descrição digitada na conta (não o padrão "Mensalidade") ganha o mês e o ano.
    expect(campo('Descrição')).toHaveValue('Aluguel sala 2 {{mes}}/{{ano}}');
    expect(campo('Valor')).toHaveValue('1.500,00');
    expect(campo(/Dia do vencimento/)).toHaveValue('31');
    expect(campo('Quantidade de meses')).toHaveValue('12');
    expect(await screen.findByTestId('cobranca-resumo')).toHaveTextContent(/Gera 12 conta\(s\) de uma vez/);
    // O envio automático é da Fase 7.
    const enviar = screen.getByRole('checkbox', { name: 'Enviar cobrança automaticamente' });
    expect(enviar).toBeDisabled();
    expect(screen.getByText(/Fase 7/)).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: 'Criar cobranças mensais' }));
    await waitFor(() => expect(gravacoes()).toHaveLength(1));
    const pedido = gravacoes()[0]!;
    expect(pedido.url.pathname).toBe('/api/contas-receber/cobrancas-recorrentes');
    expect(pedido.corpo).toMatchObject({
      pessoaId: PESSOA,
      descricaoModelo: 'Aluguel sala 2 {{mes}}/{{ano}}',
      valor: '1500.00',
      diaVencimento: 31,
      terminoTipo: 'apos_n_meses',
      terminoMeses: 12,
      terminoData: null,
      planoContasId: RECEITA,
      lojaId: LOJA_1,
      formaPagamentoId: CADERNETA,
    });
    expect(pedido.corpo).not.toHaveProperty('enviarCobrancaAuto');
    await waitFor(() => expect(aoGravar).toHaveBeenCalledWith(RESPOSTA));
    expect(aoFechar).toHaveBeenCalled();
  });

  it('indeterminado: mantém 3 meses à frente; em data: o campo da data e a contagem pelo vencimento', async () => {
    const u = userEvent.setup();
    const { gravacoes } = montar('criar');
    await screen.findByTestId('cobranca-resumo');
    preencher('Primeiro mês', '2027-01');
    await u.click(screen.getByRole('combobox', { name: /^Término/ }));
    await u.click(await screen.findByRole('option', { name: 'Indeterminado', hidden: true }));
    expect(screen.getByTestId('cobranca-resumo')).toHaveTextContent(/até 3 meses à frente de hoje/);
    expect(screen.queryByRole('textbox', { name: 'Quantidade de meses' })).not.toBeInTheDocument();

    await u.click(screen.getByRole('combobox', { name: /^Término/ }));
    await u.click(await screen.findByRole('option', { name: 'Em data', hidden: true }));
    preencher('Data de término', '2027-06-29');
    // Dia 31: junho vence no dia 30, que passa de 29/06 → janeiro a maio.
    expect(screen.getByTestId('cobranca-resumo')).toHaveTextContent(/Gera 5 conta\(s\)/);
    await u.click(screen.getByRole('button', { name: 'Criar cobranças mensais' }));
    await waitFor(() => expect(gravacoes()).toHaveLength(1));
    expect(gravacoes()[0]!.corpo).toMatchObject({
      primeiroMes: '2027-01',
      terminoTipo: 'em_data',
      terminoMeses: null,
      terminoData: '2027-06-29',
    });
  });

  it('sem descrição na conta, o padrão "Mensalidade"; a descrição longa é cortada em 150 com o sufixo', async () => {
    const { unmount } = montar('criar', 'receber', DETALHE, { descricao: '' });
    expect(await screen.findByRole('textbox', { name: 'Descrição' })).toHaveValue(
      'Mensalidade {{mes}}/{{ano}}',
    );
    unmount();
    vi.unstubAllGlobals();
    const longa = 'A'.repeat(145);
    montar('criar', 'receber', DETALHE, { descricao: longa });
    // 145 + " {{mes}}/{{ano}}" (16) passaria de 150: fica nos 150 primeiros.
    expect(await screen.findByRole('textbox', { name: 'Descrição' })).toHaveValue(
      `${longa} {{mes}}/{{ano}}`.slice(0, 150),
    );
    expect((campo('Descrição') as HTMLInputElement).value).toHaveLength(150);
  });

  it('o dia fora de 1 a 31 aparece no campo e não chama a API', async () => {
    const u = userEvent.setup();
    const { gravacoes } = montar('criar');
    await screen.findByTestId('cobranca-resumo');
    await u.clear(campo(/Dia do vencimento/));
    await u.type(campo(/Dia do vencimento/), '32');
    expect(screen.queryByTestId('cobranca-resumo')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Criar cobranças mensais' }));
    expect(await screen.findByText('O dia do vencimento vai de 1 a 31')).toBeInTheDocument();
    expect(gravacoes()).toHaveLength(0);
  });

  it('o pagar: "Repetir mensalmente", sem o envio automático', async () => {
    const u = userEvent.setup();
    const { gravacoes } = montar('criar', 'pagar');
    expect(await screen.findByText('Repetir mensalmente', { selector: 'h2' })).toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: 'Enviar cobrança automaticamente' }),
    ).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Repetir mensalmente' }));
    await waitFor(() => expect(gravacoes()).toHaveLength(1));
    expect(gravacoes()[0]!.url.pathname).toBe('/api/contas-pagar/cobrancas-recorrentes');
  });
});

describe('<ModalCobrancaMensal> alterar e encerrar (F4-B10)', () => {
  it('alterar o valor a partir de um mês, com a versão lida', async () => {
    const u = userEvent.setup();
    const { gravacoes, aoGravar } = montar('alterar');
    expect(await screen.findByTestId('cobranca-atual')).toHaveTextContent(/gerada até 03\/2027/);
    await u.type(campo('Valor novo'), '175,50');
    preencher('A partir de', '2027-02');
    await u.click(screen.getByRole('button', { name: 'Alterar valor' }));
    await waitFor(() => expect(gravacoes()).toHaveLength(1));
    const pedido = gravacoes()[0]!;
    expect(pedido.metodo).toBe('PUT');
    expect(pedido.url.pathname).toBe(`/api/contas-receber/cobrancas-recorrentes/${COBRANCA}`);
    expect(pedido.corpo).toEqual({ versao: 4, valor: '175.50', aPartirDe: '2027-02' });
    await waitFor(() => expect(aoGravar).toHaveBeenCalled());
  });

  it('o "A partir de" começa no mês atual; os meses gerados antes do escolhido aparecem na mensagem', async () => {
    const u = userEvent.setup();
    montar('alterar', 'receber', DETALHE, {}, { ...RESPOSTA, contas: 0, geradas: 2 });
    await screen.findByTestId('cobranca-atual');
    expect(screen.getByLabelText('A partir de', { exact: false })).toHaveAttribute(
      'min',
      hojeLocal().slice(0, 7),
    );
    await u.type(campo('Valor novo'), '175,00');
    preencher('A partir de', '2027-07');
    await u.click(screen.getByRole('button', { name: 'Alterar valor' }));
    expect(
      await screen.findByText(/2 mês\(es\) antes de 07\/2027 lançado\(s\) com o valor de antes/),
    ).toBeInTheDocument();
  });

  it('encerrar pede o motivo e manda o mês', async () => {
    const u = userEvent.setup();
    const { gravacoes } = montar('encerrar');
    await screen.findByTestId('cobranca-atual');
    await u.click(screen.getByRole('button', { name: 'Encerrar recorrência' }));
    expect(await screen.findByText(/Informe o motivo/)).toBeInTheDocument();
    expect(gravacoes()).toHaveLength(0);
    await u.type(campo('Motivo'), 'Cliente cancelou o plano');
    await u.click(screen.getByRole('button', { name: 'Encerrar recorrência' }));
    await waitFor(() => expect(gravacoes()).toHaveLength(1));
    expect(gravacoes()[0]!.url.pathname).toBe(
      `/api/contas-receber/cobrancas-recorrentes/${COBRANCA}/encerrar`,
    );
    expect(gravacoes()[0]!.corpo).toMatchObject({ versao: 4, motivo: 'Cliente cancelou o plano' });
  });

  it('a encerrada não oferece mudar nada', async () => {
    montar('alterar', 'receber', { ...DETALHE, status: 'encerrada' });
    expect(await screen.findByText(/já foi encerrada/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Alterar valor' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fechar' })).toBeInTheDocument();
  });
});
