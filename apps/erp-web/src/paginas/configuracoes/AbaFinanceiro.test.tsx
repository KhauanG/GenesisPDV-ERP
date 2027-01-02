/**
 * Configurações › Financeiro, a integração automática (Fase 4, F4-B19 e F4-B19b; ERP 14.10): o checklist antes de
 * ligar, o "Ligar a integração automática" (o PUT da chave, depois a oferta de gerar o passado), o "Gerar o financeiro
 * do passado" (a tarefa) e a última execução com o resumo por tipo de documento; o "Conferir" (a mesma tarefa no modo
 * conferir, com `configuracoes.ver`), a última conferência com o resumo por loja × dia × forma, as diferenças e o
 * Exportar CSV.
 */
import {
  contagemVaziaRetroativo,
  type EstadoIntegracaoFinanceira,
  type ExecucaoReprocessarFinanceiro,
  type ResultadoConferenciaFinanceiro,
  type ResultadoRetroativoFinanceiro,
} from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { salvarArquivo } from '../../util/arquivos';
import { IntegracaoFinanceira, pendenciasChecklist } from './AbaFinanceiro';

vi.mock('../../util/arquivos', () => ({ salvarArquivo: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(salvarArquivo).mockClear();
});

const PODE = ['configuracoes.ver', 'configuracoes.editar', 'contas_receber.criar'];

const estado = (e: Partial<EstadoIntegracaoFinanceira> = {}): EstadoIntegracaoFinanceira => ({
  ligada: false,
  checklist: {
    formas: [{ id: 'f1', descricao: 'PIX', faltas: ['Sem conta corrente'] }],
    lojasSemCaixaLoja: [],
    lojasSemDestinoSangria: [{ id: 'l1', nome: 'Loja Centro' }],
    chavesCongeladas: [
      { chave: 'financeiro.consolidar_vendas_quitadas', valor: 'por_sessao' },
      { chave: 'financeiro.lanca_quebra_automatica', valor: false },
    ],
  },
  ultimaExecucao: null,
  ultimaConferencia: null,
  ...e,
});

describe('integração automática do financeiro (F4-B19)', () => {
  it('conta as pendências do checklist', () => {
    expect(pendenciasChecklist(estado())).toBe(2);
  });

  it('desligada: mostra o checklist, liga pela chave e oferece gerar o passado', async () => {
    const u = userEvent.setup();
    let ligada = false;
    const { chamadas } = simularApi(...rotasSessao({ permissoes: PODE }), ({ url, metodo }) => {
      if (url.pathname === '/api/financeiro/integracao') return { corpo: estado({ ligada }) };
      if (url.pathname === '/api/configuracoes' && metodo === 'PUT') {
        ligada = true;
        return { corpo: [] };
      }
      if (url.pathname === '/api/financeiro/integracao/reprocessar')
        return { status: 202, corpo: { tarefaId: 't1' } };
      return undefined;
    });
    renderizarComSessao(<IntegracaoFinanceira />);
    expect(await screen.findByText('PIX: Sem conta corrente')).toBeInTheDocument();
    expect(screen.getByText(/Loja Centro/)).toBeInTheDocument();
    // O valor das chaves que congelam, pelo rótulo da aba.
    expect(screen.getByText(/Uma conta por sessão de caixa e forma/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Ligar a integração automática' }));
    const confirmar = await screen.findByRole('dialog', { name: 'Ligar a integração automática' });
    expect(within(confirmar).getByText(/Há 2 item\(ns\) por acertar/)).toBeInTheDocument();
    await u.click(within(confirmar).getByRole('button', { name: 'Ligar a integração' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toEqual({
      lojaId: null,
      valores: { 'financeiro.integracao_ligada': true },
    });
    const oferta = await screen.findByRole('dialog', { name: 'Integração ligada' });
    await u.click(within(oferta).getByRole('button', { name: 'Gerar o financeiro do passado' }));
    await waitFor(() =>
      expect(chamadas.some((c) => c.url.pathname === '/api/financeiro/integracao/reprocessar')).toBe(true),
    );
    expect(await screen.findByText('Ligada')).toBeInTheDocument();
  });

  it('ligada: a última execução com o resumo e o Gerar de novo', async () => {
    const resultado: ResultadoRetroativoFinanceiro = {
      modo: 'gerar',
      fases: contagemVaziaRetroativo(),
      pendentesFechados: 1,
      lotes: 2,
      pessoasRecalculadas: 0,
      trava: { p50: 10, p95: 20, maximo: 30 },
      duracaoMs: 1000,
      erros: [],
    };
    resultado.fases.vendas = {
      documentos: 12,
      gerados: 10,
      emDia: 0,
      semFinanceiro: 1,
      pendentes: 1,
      erros: 0,
    };
    simularApi(...rotasSessao({ permissoes: PODE }), ({ url }) =>
      url.pathname === '/api/financeiro/integracao'
        ? {
            corpo: estado({
              ligada: true,
              checklist: { ...estado().checklist, formas: [], lojasSemDestinoSangria: [] },
              ultimaExecucao: {
                tarefaId: 't1',
                status: 'concluida',
                progressoPct: 100,
                mensagem: null,
                erro: null,
                criadoEm: '2027-01-01T12:00:00.000Z',
                concluidaEm: '2027-01-01T12:01:00.000Z',
                usuarioNome: 'MARIA SILVA',
                resultado,
              },
            }),
          }
        : undefined,
    );
    renderizarComSessao(<IntegracaoFinanceira />);
    expect(await screen.findByText('Concluída')).toBeInTheDocument();
    expect(screen.getByText(/por MARIA SILVA/)).toBeInTheDocument();
    const linha = screen.getByRole('row', { name: /Vendas/ });
    expect(
      within(linha)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['Vendas (caixa e ERP)', '12', '10', '0', '1', '1', '0']);
    expect(screen.getByRole('button', { name: 'Gerar o financeiro do passado' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Ligar a integração automática' })).toBeNull();
  });

  it('sem "Contas a receber: Criar", vê o estado mas não liga nem gera', async () => {
    simularApi(...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }), ({ url }) =>
      url.pathname === '/api/financeiro/integracao' ? { corpo: estado() } : undefined,
    );
    renderizarComSessao(<IntegracaoFinanceira />);
    expect(await screen.findByText('Desligada')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ligar a integração automática' })).toBeNull();
  });

  it('sem "Contas a receber: Criar", com a integração ligada, não gera o passado', async () => {
    simularApi(...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }), ({ url }) =>
      url.pathname === '/api/financeiro/integracao' ? { corpo: estado({ ligada: true }) } : undefined,
    );
    renderizarComSessao(<IntegracaoFinanceira />);
    expect(await screen.findByText('Ligada')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Gerar o financeiro do passado' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ligar a integração automática' })).toBeNull();
  });

  it('em andamento: a barra de progresso e o botão desabilitado', async () => {
    simularApi(...rotasSessao({ permissoes: PODE }), ({ url }) =>
      url.pathname === '/api/financeiro/integracao'
        ? {
            corpo: estado({
              ligada: true,
              ultimaExecucao: {
                tarefaId: 't1',
                status: 'executando',
                progressoPct: 40,
                mensagem: '400 de 1.000 documentos',
                erro: null,
                criadoEm: '2027-01-01T12:00:00.000Z',
                concluidaEm: null,
                usuarioNome: null,
                resultado: null,
              },
            }),
          }
        : undefined,
    );
    renderizarComSessao(<IntegracaoFinanceira />);
    expect(await screen.findByText('400 de 1.000 documentos')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Andamento da geração' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Gerar o financeiro do passado' })).toBeDisabled();
  });
});

describe('o conferir (F4-B19b)', () => {
  const contagem = () => ({
    vendas: 3,
    recebimentos: 0,
    sessoes: 1,
    movimentos: 2,
    cancelamentos: 0,
    devolucoes: 0,
    trocas: 0,
    resgates: 0,
    conferencias: 0,
  });
  const conferencia = (
    r: Partial<ResultadoConferenciaFinanceiro> | null,
    status = 'concluida',
  ): ExecucaoReprocessarFinanceiro<ResultadoConferenciaFinanceiro> => ({
    tarefaId: 'c1',
    status,
    progressoPct: status === 'concluida' ? 100 : 30,
    mensagem: status === 'concluida' ? null : 'Conferindo as vendas',
    erro: null,
    criadoEm: '2027-01-01T13:00:00.000Z',
    concluidaEm: status === 'concluida' ? '2027-01-01T13:00:30.000Z' : null,
    usuarioNome: 'JOAO CONFERE',
    resultado:
      r === null
        ? null
        : {
            modo: 'conferir',
            documentos: contagem(),
            itens: { esperados: 9, gravados: 9 },
            totalDiferencas: 0,
            diferencas: [],
            resumo: [],
            duracaoMs: 800,
            erros: [],
            ...r,
          },
  });
  const ligado = (c: ExecucaoReprocessarFinanceiro<ResultadoConferenciaFinanceiro> | null) =>
    estado({
      ligada: true,
      checklist: { ...estado().checklist, formas: [], lojasSemDestinoSangria: [] },
      ultimaConferencia: c,
    });

  it('pede a conferência pela tarefa e mostra que não há diferença', async () => {
    const u = userEvent.setup();
    let c: ExecucaoReprocessarFinanceiro<ResultadoConferenciaFinanceiro> | null = null;
    const { chamadas } = simularApi(...rotasSessao({ permissoes: PODE }), ({ url, metodo }) => {
      if (url.pathname === '/api/financeiro/integracao') return { corpo: ligado(c) };
      if (url.pathname === '/api/financeiro/integracao/conferir' && metodo === 'POST') {
        c = conferencia({});
        return { status: 202, corpo: { tarefaId: 'c1' } };
      }
      return undefined;
    });
    renderizarComSessao(<IntegracaoFinanceira />);
    await u.click(await screen.findByRole('button', { name: 'Conferir' }));
    expect(chamadas.some((x) => x.url.pathname === '/api/financeiro/integracao/conferir')).toBe(true);
    expect(await screen.findByText(/Nenhuma diferença/)).toBeInTheDocument();
    expect(screen.getByText(/Última conferência/)).toBeInTheDocument();
    expect(screen.getByText(/por JOAO CONFERE/)).toBeInTheDocument();
    expect(
      screen.getByText(/6 documento\(s\) conferido\(s\): 9 lançamento\(s\) esperado\(s\)/),
    ).toBeInTheDocument();
  });

  it('as diferenças: o resumo por loja × dia × forma, a lista e o Exportar CSV', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: [...PODE, 'contas_receber.exportar'] }),
      ({ url }) =>
        url.pathname === '/api/financeiro/integracao'
          ? {
              corpo: ligado(
                conferencia({
                  totalDiferencas: 2,
                  diferencas: [
                    {
                      tipo: 'divergente',
                      grupo: 'conta',
                      chave: 'conta|venda|v1|p1',
                      documento: 'L01-C01-000005',
                      lojaId: 'l1',
                      loja: '1 – Loja Centro',
                      dia: '2026-12-29',
                      formaPagamentoId: 'f2',
                      forma: 'Caderneta',
                      esperado: '40.00',
                      gravado: '40.00',
                      detalhe: 'Difere em: parcelas.',
                    },
                    {
                      tipo: 'falta',
                      grupo: 'movimento',
                      chave: 'movimento|sangria|m1',
                      documento: 'Sangria do caixa 01',
                      lojaId: 'l1',
                      loja: '1 – Loja Centro',
                      dia: '2026-12-29',
                      formaPagamentoId: null,
                      forma: null,
                      esperado: '20.00',
                      gravado: null,
                      detalhe: 'Nada gravado para o documento.',
                    },
                  ],
                  resumo: [
                    {
                      lojaId: 'l1',
                      loja: '1 – Loja Centro',
                      dia: '2026-12-29',
                      formaPagamentoId: 'f2',
                      forma: 'Caderneta',
                      diferencas: 1,
                      esperado: '40.00',
                      gravado: '40.00',
                    },
                  ],
                }),
              ),
            }
          : url.pathname === '/api/financeiro/integracao/conferencias/c1/exportar'
            ? {
                arquivo: {
                  conteudo: 'x',
                  cabecalhos: { 'Content-Disposition': 'attachment; filename="Conferencia_financeiro.csv"' },
                },
              }
            : undefined,
    );
    renderizarComSessao(<IntegracaoFinanceira />);
    expect(await screen.findByText('2 diferença(s)')).toBeInTheDocument();
    const resumo = screen.getByRole('table', { name: 'Diferenças por loja, dia e forma' });
    expect(
      within(within(resumo).getAllByRole('row')[1]!)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['1 – Loja Centro', '29/12/2026', 'Caderneta', '1', 'R$ 40,00', 'R$ 40,00']);
    const lista = screen.getByRole('table', { name: 'Diferenças' });
    const linhas = within(lista).getAllByRole('row');
    expect(within(linhas[1]!).getByText('Valores diferentes')).toBeInTheDocument();
    expect(within(linhas[2]!).getByText('Falta no financeiro')).toBeInTheDocument();
    expect(within(linhas[2]!).getByText('—')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Exportar CSV' }));
    await waitFor(() =>
      expect(salvarArquivo).toHaveBeenCalledWith(expect.anything(), 'Conferencia_financeiro.csv'),
    );
    expect(chamadas.find((x) => x.url.pathname.endsWith('/exportar'))!.url.searchParams.get('formato')).toBe(
      'csv',
    );
  });

  const comDiferenca = (r: Partial<ResultadoConferenciaFinanceiro> = {}) =>
    conferencia({
      totalDiferencas: 1,
      diferencas: [
        {
          tipo: 'divergente',
          grupo: 'conta',
          chave: 'conta|venda|v1|p1',
          documento: 'L01-C01-000005',
          lojaId: 'l1',
          loja: '1 – Loja Centro',
          dia: '2026-12-29',
          formaPagamentoId: 'f2',
          forma: 'Caderneta',
          esperado: '40.00',
          gravado: '40.00',
          detalhe: 'Difere em: parcelas.',
        },
      ],
      resumo: [
        {
          lojaId: 'l1',
          loja: '1 – Loja Centro',
          dia: '2026-12-29',
          formaPagamentoId: 'f2',
          forma: 'Caderneta',
          diferencas: 1,
          esperado: '40.00',
          gravado: '40.00',
        },
      ],
      ...r,
    });

  it('com diferenças, o Exportar CSV some sem "Contas a receber: Exportar" e "Relatórios: Exportar", e sem poder conferir', async () => {
    for (const permissoes of [
      PODE,
      ['configuracoes.ver', 'contas_receber.exportar', 'relatorios.exportar'],
    ]) {
      simularApi(...rotasSessao({ permissoes }), ({ url }) =>
        url.pathname === '/api/financeiro/integracao' ? { corpo: ligado(comDiferenca()) } : undefined,
      );
      const { unmount } = renderizarComSessao(<IntegracaoFinanceira />);
      expect(await screen.findByText(/1 diferença\(s\)/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Exportar CSV' })).toBeNull();
      unmount();
    }
  });

  it('acima do limite guardado, diz que o Exportar traz só as primeiras 5.000', async () => {
    simularApi(...rotasSessao({ permissoes: [...PODE, 'relatorios.exportar'] }), ({ url }) =>
      url.pathname === '/api/financeiro/integracao'
        ? { corpo: ligado(comDiferenca({ totalDiferencas: 8000 })) }
        : undefined,
    );
    renderizarComSessao(<IntegracaoFinanceira />);
    expect(
      await screen.findByText('8.000 diferença(s) (aqui, as 1 primeiras; as 5.000 primeiras no Exportar)'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Exportar CSV' })).toBeInTheDocument();
  });

  it('sem poder conferir, só as contagens (a API esconde a lista); de algumas lojas, o aviso', async () => {
    simularApi(...rotasSessao({ permissoes: ['configuracoes.ver'] }), ({ url }) =>
      url.pathname === '/api/financeiro/integracao'
        ? {
            corpo: ligado(
              comDiferenca({ totalDiferencas: 3, diferencas: [], resumo: [], detalheOculto: true }),
            ),
          }
        : undefined,
    );
    const { unmount } = renderizarComSessao(<IntegracaoFinanceira />);
    expect(
      await screen.findByText(/3 diferença\(s\)\. A lista fica para quem pode conferir/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Diferenças' })).toBeNull();
    expect(screen.queryByText(/Nenhuma diferença/)).toBeNull();
    unmount();
    simularApi(...rotasSessao({ permissoes: PODE }), ({ url }) =>
      url.pathname === '/api/financeiro/integracao'
        ? {
            corpo: ligado(
              comDiferenca({ totalDiferencas: 0, diferencas: [], resumo: [], somenteLojasPermitidas: true }),
            ),
          }
        : undefined,
    );
    renderizarComSessao(<IntegracaoFinanceira />);
    expect(await screen.findByText('Nenhuma diferença nas lojas que você vê.')).toBeInTheDocument();
    expect(screen.getByText(/Só as diferenças das lojas que você vê/)).toBeInTheDocument();
  });

  it('sem "Configurações: Ver" não confere; com a conferência andando, os dois botões ficam desabilitados', async () => {
    simularApi(...rotasSessao({ permissoes: ['configuracoes.editar', 'contas_receber.criar'] }), ({ url }) =>
      url.pathname === '/api/financeiro/integracao' ? { corpo: ligado(null) } : undefined,
    );
    const { unmount } = renderizarComSessao(<IntegracaoFinanceira />);
    expect(await screen.findByRole('button', { name: 'Gerar o financeiro do passado' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Conferir' })).toBeNull();
    unmount();
    simularApi(...rotasSessao({ permissoes: PODE }), ({ url }) =>
      url.pathname === '/api/financeiro/integracao'
        ? { corpo: ligado(conferencia(null, 'executando')) }
        : undefined,
    );
    renderizarComSessao(<IntegracaoFinanceira />);
    expect(await screen.findByText('Conferindo as vendas')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Andamento da conferência' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Conferir' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Gerar o financeiro do passado' })).toBeDisabled();
  });
});
