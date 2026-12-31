/**
 * Configurações › Financeiro (Fase 4, F4-B6; ERP 9.7, 10.3.9): as chaves da aba, o seletor de conta corrente da
 * conta de destino da sangria (na empresa e em Lojas › Parâmetros), a multa até 2 %, as chaves congeladas depois de
 * ligada a integração e os templates dos recibos e do e-mail.
 */
import {
  CONFIGURACOES,
  type ContaCorrenteConfiguracao,
  type TemplateDocumentoResumo,
  type ValorConfiguracao,
} from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { PARAMETROS_LOJA } from '../lojas/Lojas';
import { CamposConfiguracoes, CONTA_FORA_DO_ACESSO, opcoesContaCorrente } from './CamposConfiguracoes';
import { Configuracoes } from './Configuracoes';
import { ABA_FINANCEIRO } from './rotulos';

afterEach(() => vi.unstubAllGlobals());

const LOJA = '01928f3a-0000-7000-8000-0000000000f1';
const COFRE = '01928f3a-0000-7000-8000-0000000000c1';
const BANCO = '01928f3a-0000-7000-8000-0000000000c2';
const VELHA = '01928f3a-0000-7000-8000-0000000000c3';
const ESCREVE = ['configuracoes.ver', 'configuracoes.editar'];
const SANGRIA = 'financeiro.conta_destino_sangria';

const valor = (chave: string, v: Partial<ValorConfiguracao>): ValorConfiguracao => {
  const def = CONFIGURACOES.find((c) => c.chave === chave)!;
  return {
    chave,
    valor: def.padrao,
    padrao: def.padrao,
    loja: def.loja,
    pdv: def.pdv,
    segredo: false,
    lojasSobrepondo: 0,
    ...v,
  };
};

/** O que a API devolve para `grupos=financeiro` (sem a loja: todas; com a loja: só as de loja). */
function financeiro(lojaId: string | null, extra: Record<string, Partial<ValorConfiguracao>> = {}) {
  return CONFIGURACOES.filter((c) => c.chave.startsWith('financeiro.') && (!lojaId || c.loja)).map((c) =>
    valor(c.chave, extra[c.chave] ?? {}),
  );
}

const CONTAS: ContaCorrenteConfiguracao[] = [
  { id: COFRE, descricao: 'Cofre – Loja 1', lojaId: LOJA, ativa: true },
  { id: BANCO, descricao: 'Banco X – conta movimento', lojaId: null, ativa: true },
  { id: VELHA, descricao: 'Cofre antigo', lojaId: LOJA, ativa: false },
];

describe('aba Financeiro (ERP 9.7)', () => {
  it('tem todas as financeiro.* editáveis do catálogo, uma vez só; o boleto desabilitado pela Fase 7', () => {
    const chaves = ABA_FINANCEIRO.map((i) => i.chave);
    expect(new Set(chaves).size).toBe(chaves.length);
    // A integração ligada não aparece como campo: liga pelo botão próprio (F4-B19).
    const doCatalogo = CONFIGURACOES.filter(
      (c) => c.chave.startsWith('financeiro.') && c.chave !== 'financeiro.integracao_ligada',
    ).map((c) => c.chave);
    expect([...chaves].sort()).toEqual(doCatalogo.sort());
    expect(ABA_FINANCEIRO.find((i) => i.chave === 'financeiro.gera_boleto_automaticamente')!.fase).toBe(
      'Fase 7',
    );
    expect(ABA_FINANCEIRO.filter((i) => i.congelaComIntegracao).map((i) => i.chave)).toEqual([
      'financeiro.consolidar_vendas_quitadas',
      'financeiro.lanca_quebra_automatica',
    ]);
    // A conta de destino da sangria aparece em Lojas › Parâmetros sem o selo da fase (deixou de ser "Fase 4").
    const naLoja = PARAMETROS_LOJA.find((i) => i.chave === SANGRIA)!;
    expect(naLoja.tipo).toBe('contaCorrente');
    expect(naLoja.fase).toBeUndefined();
  });

  it('as opções do seletor: as ativas, a inativa só se for a gravada, e a fora do acesso com o aviso', () => {
    expect(opcoesContaCorrente(CONTAS, '').map((o) => o.label)).toEqual([
      'Cofre – Loja 1',
      'Banco X – conta movimento',
    ]);
    expect(opcoesContaCorrente(CONTAS, VELHA).map((o) => o.label)).toContain('Cofre antigo (inativa)');
    const outra = '01928f3a-0000-7000-8000-0000000000c9';
    expect(opcoesContaCorrente(CONTAS, outra).at(-1)).toEqual({ value: outra, label: CONTA_FORA_DO_ACESSO });
    expect(opcoesContaCorrente(undefined, outra)).toEqual([{ value: outra, label: 'Carregando…' }]);
  });

  it('a aba nas Configurações: juros de 2 %, multa de 2 % e os templates dos recibos e do e-mail', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(...rotasSessao({ permissoes: ESCREVE }), ({ url, metodo }) => {
      if (url.pathname === '/api/configuracoes' && metodo === 'GET') return { corpo: financeiro(null) };
      if (url.pathname === '/api/configuracoes' && metodo === 'PUT') return { corpo: financeiro(null) };
      if (url.pathname === '/api/configuracoes/contas-correntes')
        return { corpo: CONTAS.filter((c) => c.lojaId === null) };
      if (url.pathname === '/api/templates-documentos')
        return { corpo: [] satisfies TemplateDocumentoResumo[] };
      return undefined;
    });
    renderizarComSessao(<Configuracoes />, '/configuracoes/financeiro', '/configuracoes/:aba?');
    const juros = await screen.findByRole('textbox', { name: 'Juros ao mês (%)' });
    const multa = screen.getByRole('textbox', { name: 'Multa por atraso (%)' });
    await u.clear(juros);
    await u.type(juros, '2');
    await u.clear(multa);
    // O campo não passa do teto de 2 % (a API confere de novo).
    await u.type(multa, '2,5');
    await u.tab();
    expect(multa).toHaveValue('2 %');
    // O boleto é da Fase 7: desabilitado. A conta de destino na empresa lista só as sem loja.
    expect(screen.getByRole('switch', { name: 'Gera boleto automaticamente' })).toBeDisabled();
    expect(screen.getAllByText('Fase 7').length).toBeGreaterThan(0);
    expect(
      chamadas
        .find((c) => c.url.pathname === '/api/configuracoes/contas-correntes')!
        .url.searchParams.get('lojaId'),
    ).toBeNull();
    // Os templates da aba: os dois recibos e o e-mail.
    await waitFor(() =>
      expect(
        chamadas.find((c) => c.url.pathname === '/api/templates-documentos')?.url.searchParams.get('tipos'),
      ).toBe('recibo_receber,recibo_pagar,email_cliente'),
    );
    await u.click(screen.getAllByRole('button', { name: 'Gravar' })[0]!);
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toEqual({
      lojaId: null,
      valores: { 'financeiro.juros_mes_pct': '2', 'financeiro.multa_pct': '2' },
    });
  });

  it('Lojas › Parâmetros: o "Cofre – Loja 1" como destino da sangria, das contas da loja', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(...rotasSessao({ permissoes: ESCREVE }), ({ url, metodo }) => {
      if (url.pathname === '/api/configuracoes' && metodo === 'GET') return { corpo: financeiro(LOJA) };
      if (url.pathname === '/api/configuracoes' && metodo === 'PUT') return { corpo: financeiro(LOJA) };
      if (url.pathname === '/api/configuracoes/contas-correntes') return { corpo: CONTAS };
      return undefined;
    });
    renderizarComSessao(
      <CamposConfiguracoes itens={ABA_FINANCEIRO.filter((i) => i.chave === SANGRIA)} lojaId={LOJA} />,
    );
    const campo = await screen.findByRole('combobox', { name: 'Conta de destino da sangria' });
    expect(
      chamadas
        .find((c) => c.url.pathname === '/api/configuracoes/contas-correntes')!
        .url.searchParams.get('lojaId'),
    ).toBe(LOJA);
    expect(campo).toBeDisabled();
    await u.click(screen.getByText('Personalizar'));
    await u.click(campo);
    // A inativa não é oferecida; a sem loja (o banco) sim.
    expect(
      await screen.findByRole('option', { name: 'Banco X – conta movimento', hidden: true }),
    ).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Cofre antigo/, hidden: true })).toBeNull();
    await u.click(screen.getByRole('option', { name: 'Cofre – Loja 1', hidden: true }));
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toEqual({
      lojaId: LOJA,
      valores: { [SANGRIA]: COFRE },
    });
  });

  it('o erro da API (conta de outra loja) volta no campo', async () => {
    const u = userEvent.setup();
    simularApi(...rotasSessao({ permissoes: ESCREVE }), ({ url, metodo }) => {
      if (url.pathname === '/api/configuracoes' && metodo === 'GET')
        return { corpo: financeiro(LOJA, { [SANGRIA]: { valor: null } }) };
      if (url.pathname === '/api/configuracoes' && metodo === 'PUT')
        return {
          status: 422,
          corpo: {
            codigo: 'VALIDACAO',
            mensagem: 'Verifique os campos destacados.',
            campos: { [SANGRIA]: ['A conta corrente é de outra loja'] },
          },
        };
      if (url.pathname === '/api/configuracoes/contas-correntes') return { corpo: CONTAS };
      return undefined;
    });
    renderizarComSessao(
      <CamposConfiguracoes itens={ABA_FINANCEIRO.filter((i) => i.chave === SANGRIA)} lojaId={LOJA} />,
    );
    const campo = await screen.findByRole('combobox', { name: 'Conta de destino da sangria' });
    await u.click(screen.getByText('Personalizar'));
    await u.click(campo);
    await u.click(await screen.findByRole('option', { name: 'Cofre – Loja 1', hidden: true }));
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    expect(await screen.findByText('A conta corrente é de outra loja')).toBeInTheDocument();
  });

  it('com a integração ligada, a consolidação e a quebra automática ficam desabilitadas, com a explicação', async () => {
    simularApi(...rotasSessao({ permissoes: ESCREVE }), ({ url, metodo }) => {
      if (url.pathname === '/api/configuracoes' && metodo === 'GET')
        return { corpo: financeiro(null, { 'financeiro.integracao_ligada': { valor: true } }) };
      if (url.pathname === '/api/configuracoes/contas-correntes') return { corpo: [] };
      return undefined;
    });
    renderizarComSessao(<CamposConfiguracoes itens={ABA_FINANCEIRO} />);
    const quebra = await screen.findByRole('switch', {
      name: 'Lançar quebra/sobra de caixa automaticamente',
    });
    expect(quebra).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Consolidação das vendas quitadas' })).toBeDisabled();
    const avisos = document.querySelectorAll('[data-aviso="chave-congelada"]');
    expect(avisos).toHaveLength(2);
    expect(avisos[0]!.textContent).toContain('integração automática do financeiro foi ligada');
    // As outras continuam editáveis.
    expect(screen.getByRole('textbox', { name: 'Juros ao mês (%)' })).toBeEnabled();
    const linha = document.querySelector('[data-chave="financeiro.juros_mes_pct"]') as HTMLElement;
    expect(within(linha).queryByText(/integração automática do financeiro foi ligada/)).toBeNull();
  });

  it('com a integração desligada, as duas ficam editáveis, sem o aviso', async () => {
    simularApi(...rotasSessao({ permissoes: ESCREVE }), ({ url, metodo }) => {
      if (url.pathname === '/api/configuracoes' && metodo === 'GET') return { corpo: financeiro(null) };
      if (url.pathname === '/api/configuracoes/contas-correntes') return { corpo: [] };
      return undefined;
    });
    renderizarComSessao(<CamposConfiguracoes itens={ABA_FINANCEIRO} />);
    expect(
      await screen.findByRole('switch', { name: 'Lançar quebra/sobra de caixa automaticamente' }),
    ).toBeEnabled();
    expect(document.querySelectorAll('[data-aviso="chave-congelada"]')).toHaveLength(0);
  });
});
