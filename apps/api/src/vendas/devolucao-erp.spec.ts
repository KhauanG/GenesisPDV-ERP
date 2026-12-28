/**
 * As regras puras da devolução no ERP (F3-B59; ERP 15.4.3; D245): os bloqueios comuns com o cancelamento, com os
 * textos da devolução e sem o `com_troca` nem o da integração, os da devolução (baixa interna, nada a devolver) e os
 * avisos do caixa de origem, que na devolução pedem todos o "Estou ciente". A gravação, o estoque, o vale e a corrida
 * com o caixa estão em `test/integracao/devolucao-erp.test.ts`.
 */
import { VERSAO_PDV_LE_STATUS_VENDA } from '@genesis/shared';
import { describe, expect, it } from 'vitest';
import {
  avisosCancelamento,
  avisosDaVendaNoErp,
  bloqueioCancelamento,
  type TerminalDaVenda,
  type VendaParaCancelar,
} from './cancelamento-erp.js';
import { bloqueioDevolucao, resolucoesDisponiveis, type ItemDaVendaDevolucao } from './devolucao-erp.js';

const VENDA = '0190a000-0000-7000-8000-000000000001';
const TERMINAL = '0190a000-0000-7000-8000-0000000000aa';
const AGORA = new Date('2026-11-26T15:00:00Z');

const venda = (extra: Partial<VendaParaCancelar> = {}): VendaParaCancelar => ({
  id: VENDA,
  numeroExibicao: 'L01-C02-000123',
  lojaId: '0190a000-0000-7000-8000-000000000011',
  caixaId: '0190a000-0000-7000-8000-000000000022',
  numeroCaixa: 2,
  terminalId: TERMINAL,
  sessaoCaixaId: '0190a000-0000-7000-8000-000000000033',
  canal: 'pdv',
  sessaoStatus: 'fechada',
  status: 'finalizada',
  statusFiscal: 'nao_aplicavel',
  cancelamentoOrigem: null,
  total: '25.90',
  valorVale: '0.00',
  valorValeCancelado: '0.00',
  valorAPrazo: '0.00',
  baixaInterna: false,
  ...extra,
});

const terminal = (extra: Partial<TerminalDaVenda> = {}): TerminalDaVenda => ({
  id: TERMINAL,
  numeroCaixa: 2,
  descricao: 'PC do balcão',
  status: 'ativo',
  versaoApp: VERSAO_PDV_LE_STATUS_VENDA,
  ultimoContatoEm: new Date(AGORA.getTime() - 30_000),
  eventosPendentes: 0,
  vendasCancelamentoPendente: [],
  origem: true,
  ...extra,
});

const item = (extra: Partial<ItemDaVendaDevolucao> = {}): ItemDaVendaDevolucao => ({
  id: '0190a000-0000-7000-8000-0000000000b1',
  sequencia: 1,
  produtoId: '0190a000-0000-7000-8000-0000000000c1',
  variacaoId: null,
  produtoCodigo: 10,
  descricao: 'CERVEJA LATA',
  unidade: 'UN',
  quantidade: '2.000',
  quantidadeDevolvida: '0.000',
  valorLiquido: '10.00',
  loteId: null,
  cancelado: false,
  casco: false,
  kitGrupoId: null,
  kitDescricao: null,
  ...extra,
});

describe('bloqueioDevolucao (D245)', () => {
  it('a venda de sessão fechada com item a devolver: pode devolver, mesmo já devolvida em parte', () => {
    expect(bloqueioDevolucao(venda(), [terminal()], null, [item()])).toBeNull();
    expect(
      bloqueioDevolucao(venda(), [terminal()], null, [item({ quantidadeDevolvida: '1.000' })]),
    ).toBeNull();
  });

  it('os bloqueios do cancelamento com os textos da devolução', () => {
    expect(bloqueioDevolucao(venda({ status: 'cancelada' }), [], null, [item()])).toMatchObject({
      codigo: 'ja_cancelada',
      mensagem: expect.stringContaining('não há o que devolver'),
    });
    expect(bloqueioDevolucao(venda({ status: 'pedido_pendente' }), [], null, [item()])?.mensagem).toBe(
      'Só a venda finalizada pode ser devolvida.',
    );
    expect(bloqueioDevolucao(venda({ statusFiscal: 'autorizada' }), [], null, [item()])?.mensagem).toContain(
      'nota de devolução',
    );
    expect(bloqueioDevolucao(venda(), [], 'retido', [item()])).toMatchObject({
      codigo: 'cancelamento_pendente_no_caixa',
      mensagem: expect.stringContaining('em vez de devolver aqui'),
    });
    const pendente = terminal({ vendasCancelamentoPendente: [VENDA] });
    expect(bloqueioDevolucao(venda(), [pendente], null, [item()])?.codigo).toBe(
      'cancelamento_pendente_no_caixa',
    );
    expect(bloqueioDevolucao(venda({ sessaoStatus: 'aberta' }), [], null, [item()])).toMatchObject({
      codigo: 'sessao_aberta',
      mensagem: expect.stringContaining('faça a troca no caixa'),
    });
  });

  it('a venda de integração e a do ERP se devolvem (o cancelamento da integração é na plataforma)', () => {
    const integracao = venda({ canal: 'ifood', sessaoStatus: null, terminalId: null });
    expect(bloqueioDevolucao(integracao, [], null, [item()])).toBeNull();
    expect(bloqueioCancelamento(integracao, [], false)?.codigo).toBe('nao_pdv');
    expect(
      bloqueioDevolucao(venda({ canal: 'erp', sessaoStatus: null, terminalId: null }), [], null, [item()]),
    ).toBeNull();
  });

  it('a baixa interna não tem devolução; sem item a devolver (todo devolvido, cancelado ou casco), também não', () => {
    expect(bloqueioDevolucao(venda({ baixaInterna: true }), [], null, [item()])?.codigo).toBe(
      'baixa_interna',
    );
    for (const i of [
      item({ quantidadeDevolvida: '2.000' }),
      item({ cancelado: true }),
      item({ casco: true }),
    ])
      expect(bloqueioDevolucao(venda(), [], null, [i])?.codigo).toBe('nada_a_devolver');
  });
});

describe('avisosDaVendaNoErp na devolução', () => {
  it('offline e eventos pendentes pedem o ciente, com o texto da troca', () => {
    const offline = avisosDaVendaNoErp([terminal({ ultimoContatoEm: null })], 'devolucao', AGORA);
    expect(offline).toEqual([
      expect.objectContaining({
        codigo: 'terminal_offline',
        exigeConfirmacao: true,
        mensagem: expect.stringContaining('uma troca ou um cancelamento desta venda'),
      }),
    ]);
    // Online, mas com eventos ainda por enviar: o mesmo ciente, com o texto da troca.
    const pendentes = avisosDaVendaNoErp([terminal({ eventosPendentes: 2 })], 'devolucao', AGORA);
    expect(pendentes).toEqual([
      {
        codigo: 'eventos_pendentes',
        exigeConfirmacao: true,
        mensagem: expect.stringContaining('uma troca ou um cancelamento desta venda'),
      },
    ]);
    expect(pendentes[0]!.mensagem).toContain('com 2 evento(s) pendente(s)');
  });

  it('o caixa abaixo da versão que lê a projeção pede o ciente na devolução e só informa no cancelamento', () => {
    const antigo = [terminal({ versaoApp: '0.13.0' })];
    expect(avisosDaVendaNoErp(antigo, 'devolucao', AGORA)).toEqual([
      expect.objectContaining({ codigo: 'versao_sem_status', exigeConfirmacao: true }),
    ]);
    expect(avisosCancelamento(antigo, AGORA)).toEqual([
      expect.objectContaining({ codigo: 'versao_sem_status', exigeConfirmacao: false }),
    ]);
  });
});

describe('resolucoesDisponiveis (D230)', () => {
  it('o vale-troca só com a v3 do venda.finalizada anunciada', () => {
    expect(resolucoesDisponiveis(true)).toEqual(['vale_troca', 'dinheiro']);
    expect(resolucoesDisponiveis(false)).toEqual(['dinheiro']);
  });
});
