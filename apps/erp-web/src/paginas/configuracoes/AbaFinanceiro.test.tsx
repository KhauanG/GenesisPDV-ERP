/**
 * Configurações › Financeiro, a integração automática (Fase 4, F4-B19; ERP 14.10): o checklist antes de ligar, o
 * "Ligar a integração automática" (o PUT da chave, depois a oferta de gerar o passado), o "Gerar o financeiro do
 * passado" (a tarefa) e a última execução com o resumo por tipo de documento.
 */
import {
  contagemVaziaRetroativo,
  type EstadoIntegracaoFinanceira,
  type ResultadoRetroativoFinanceiro,
} from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { IntegracaoFinanceira, pendenciasChecklist } from './AbaFinanceiro';

afterEach(() => vi.unstubAllGlobals());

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
