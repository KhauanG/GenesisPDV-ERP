import type { AtalhoPdv, ValorConfiguracao } from '@genesis/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTiposProdutoHabilitados } from '../../api/produtos';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { CamposConfiguracoes, paraCatalogo } from './CamposConfiguracoes';
import { Configuracoes, TabelaAtalhos, validarAtalhos } from './Configuracoes';
import { ABA_GERAL, type RotuloConfiguracao } from './rotulos';

afterEach(() => vi.unstubAllGlobals());

const LOJA = '01928f3a-0000-7000-8000-0000000000f1';
const ITENS: RotuloConfiguracao[] = [
  { chave: 'pdv.fechamento_cego', rotulo: 'Fechamento cego', tipo: 'bool', bloco: 'Avançado' },
  {
    chave: 'pdv.valor_limite_sangria',
    rotulo: 'Valor limite de sangria',
    tipo: 'dinheiro',
    bloco: 'Avançado',
  },
];
const valor = (chave: string, v: Partial<ValorConfiguracao>): ValorConfiguracao => ({
  chave,
  valor: null,
  padrao: null,
  loja: true,
  pdv: true,
  segredo: false,
  lojasSobrepondo: 0,
  ...v,
});

describe('paraCatalogo', () => {
  it('converte os valores da tela para o formato do catálogo', () => {
    expect(paraCatalogo('dinheiro', 1500)).toBe('1500.00');
    expect(paraCatalogo('pct', 3.5)).toBe('3.5');
    expect(paraCatalogo('int', '7')).toBe(7);
    expect(paraCatalogo('dinheiro', '')).toBeNull();
  });
});

describe('<CamposConfiguracoes>', () => {
  it('empresa: grava só as chaves alteradas; 🏬 quando uma loja sobrepõe', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url, metodo }) =>
        url.pathname === '/api/configuracoes'
          ? metodo === 'GET'
            ? {
                corpo: [
                  valor('pdv.fechamento_cego', { valor: true, padrao: true }),
                  valor('pdv.valor_limite_sangria', {
                    valor: '1500.00',
                    valorEmpresa: '1500.00',
                    lojasSobrepondo: 1,
                  }),
                ],
              }
            : { corpo: [] }
          : undefined,
    );
    renderizarComSessao(<CamposConfiguracoes itens={ITENS} />);
    expect(await screen.findByLabelText('Sobreposto por loja')).toBeInTheDocument();
    await u.click(screen.getByRole('switch', { name: 'Fechamento cego' }));
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toEqual({
      lojaId: null,
      valores: { 'pdv.fechamento_cego': false },
    });
  });

  it('loja: "Herdar da empresa" manda nulo; "Personalizar" manda o valor da loja', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url, metodo }) =>
        url.pathname === '/api/configuracoes'
          ? metodo === 'GET'
            ? {
                corpo: [
                  valor('pdv.fechamento_cego', { valor: false, padrao: true, valorLoja: false }),
                  valor('pdv.valor_limite_sangria', { valor: '1500.00', valorEmpresa: '1500.00' }),
                ],
              }
            : { corpo: [] }
          : undefined,
    );
    renderizarComSessao(<CamposConfiguracoes itens={ITENS} lojaId={LOJA} />);
    const campoSangria = await screen.findByRole('textbox', { name: 'Valor limite de sangria' });
    expect(campoSangria).toBeDisabled();
    expect(campoSangria).toHaveValue('R$ 1.500,00');
    // Linhas: fechamento cego (personalizado) e sangria (herdando).
    const herdar = screen.getAllByText('Herdar da empresa');
    const personalizar = screen.getAllByText('Personalizar');
    await u.click(herdar[0]!);
    await u.click(personalizar[1]!);
    await u.clear(campoSangria);
    await u.type(campoSangria, '800');
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toEqual({
      lojaId: LOJA,
      valores: { 'pdv.fechamento_cego': null, 'pdv.valor_limite_sangria': '800.00' },
    });
  });
});

describe('<CamposConfiguracoes>: tolerância da conferência (D47, ajustável pelo dono)', () => {
  const TOTAL = 'estoque.tolerancia_conferencia_total_pct';
  const ITEM = 'estoque.tolerancia_conferencia_item_pct';
  const itens = ABA_GERAL.filter((i) => i.chave === TOTAL || i.chave === ITEM);

  it('as duas chaves estão na aba Geral (bloco Estoque), também nos Parâmetros da loja', () => {
    expect(itens.map((i) => [i.chave, i.tipo, i.bloco])).toEqual([
      [TOTAL, 'pct', 'Estoque'],
      [ITEM, 'pct', 'Estoque'],
    ]);
  });

  it('empresa e loja: o percentual é editável e vai no formato do catálogo', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url, metodo }) =>
        url.pathname === '/api/configuracoes'
          ? metodo === 'GET'
            ? {
                corpo: [
                  valor(TOTAL, { valor: '1', padrao: '1', valorEmpresa: '1' }),
                  valor(ITEM, { valor: '5', padrao: '5', valorEmpresa: '5' }),
                ],
              }
            : { corpo: [] }
          : undefined,
    );
    const { unmount } = renderizarComSessao(<CamposConfiguracoes itens={itens} />);
    const total = await screen.findByRole('textbox', { name: 'Conferência: tolerância total (%)' });
    expect(total).toBeEnabled();
    await u.clear(total);
    await u.type(total, '2,5');
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toEqual({
      lojaId: null,
      valores: { [TOTAL]: '2.5' },
    });
    unmount();

    // Na loja (o CD usa o da empresa): "Personalizar" e o valor próprio.
    renderizarComSessao(<CamposConfiguracoes itens={itens} lojaId={LOJA} />);
    const item = await screen.findByRole('textbox', { name: 'Conferência: tolerância por item (%)' });
    expect(item).toBeDisabled();
    await u.click(screen.getAllByText('Personalizar')[1]!);
    await u.clear(item);
    await u.type(item, '3');
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    await waitFor(() => expect(chamadas.filter((c) => c.metodo === 'PUT')).toHaveLength(2));
    expect(chamadas.filter((c) => c.metodo === 'PUT')[1]!.corpo).toEqual({
      lojaId: LOJA,
      valores: { [ITEM]: '3' },
    });
  });
});

describe('<CamposConfiguracoes>: layout da etiqueta de balança (F3-B21; PDV 10.6, 10.10 regra 4)', () => {
  const CODIGO = 'geral.balanca_tamanho_codigo';
  const VALOR = 'geral.balanca_tamanho_valor';
  const itens = ABA_GERAL.filter((i) => i.chave === CODIGO || i.chave === VALOR);

  it('código 6 com o valor 6 não grava (não cabe nos 13 dígitos); código 6 com valor 5 grava', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url, metodo }) =>
        url.pathname === '/api/configuracoes'
          ? metodo === 'GET'
            ? { corpo: [valor(CODIGO, { valor: 5, padrao: 5 }), valor(VALOR, { valor: 6, padrao: 6 })] }
            : { corpo: [] }
          : undefined,
    );
    renderizarComSessao(<CamposConfiguracoes itens={itens} />);
    const codigo = await screen.findByRole('textbox', { name: 'Dígitos do código (PLU)' });
    await u.clear(codigo);
    await u.type(codigo, '6');
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    expect(await screen.findAllByText(/não cabem nos 13 dígitos/)).toHaveLength(2);
    expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(false);

    const valorCampo = screen.getByRole('textbox', { name: 'Dígitos do valor' });
    await u.clear(valorCampo);
    await u.type(valorCampo, '5');
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toEqual({
      lojaId: null,
      valores: { [CODIGO]: 6, [VALOR]: 5 },
    });
  });
});

describe('<CamposConfiguracoes>: chaves de tipo de produto (F2-B1)', () => {
  /** Mostra a lista guardada do cadastro de produtos, no mesmo QueryClient da tela de configurações. */
  function SondaTipos() {
    return <div data-testid="tipos">{useTiposProdutoHabilitados().join(',')}</div>;
  }

  it('gravar produtos.variacoes_habilitadas relê os tipos que o cadastro oferece', async () => {
    const u = userEvent.setup();
    let ligada = false;
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url, metodo }) => {
        if (url.pathname === '/api/produtos/tipos-habilitados') {
          return { corpo: { tipos: ligada ? ['simples', 'com_variacoes'] : ['simples'] } };
        }
        // Todos os caixas já com a guarda das variações (F2-B34): grava sem perguntar.
        if (url.pathname === '/api/configuracoes/terminais-sem-guarda-variacoes') {
          return { corpo: { versaoMinima: '0.11.0', terminais: [], outrasLojas: 0 } };
        }
        if (url.pathname !== '/api/configuracoes') return undefined;
        if (metodo === 'GET') {
          return { corpo: [valor('produtos.variacoes_habilitadas', { valor: ligada, padrao: false })] };
        }
        ligada = true;
        return { corpo: [] };
      },
    );
    renderizarComSessao(
      <>
        <CamposConfiguracoes
          itens={[
            {
              chave: 'produtos.variacoes_habilitadas',
              rotulo: 'Cadastrar produtos "Com variações"',
              tipo: 'bool',
              bloco: 'Produtos',
            },
          ]}
        />
        <SondaTipos />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('tipos')).toHaveTextContent(/^simples$/));
    await u.click(await screen.findByRole('switch', { name: 'Cadastrar produtos "Com variações"' }));
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    // Sem a invalidação, o staleTime de 5 min seguraria a lista antiga.
    await waitFor(() => expect(screen.getByTestId('tipos')).toHaveTextContent('simples,com_variacoes'));
    expect(chamadas.filter((c) => c.url.pathname === '/api/produtos/tipos-habilitados')).toHaveLength(2);
  });

  it('gravar outra chave não relê os tipos', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url, metodo }) => {
        if (url.pathname === '/api/produtos/tipos-habilitados') return { corpo: { tipos: ['simples'] } };
        if (url.pathname !== '/api/configuracoes') return undefined;
        return metodo === 'GET'
          ? { corpo: [valor('pdv.fechamento_cego', { valor: true, padrao: true })] }
          : { corpo: [] };
      },
    );
    renderizarComSessao(
      <>
        <CamposConfiguracoes itens={ITENS} />
        <SondaTipos />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('tipos')).toHaveTextContent(/^simples$/));
    await u.click(await screen.findByRole('switch', { name: 'Fechamento cego' }));
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    await waitFor(() =>
      expect(chamadas.filter((c) => c.url.pathname === '/api/configuracoes')).toHaveLength(3),
    );
    expect(chamadas.filter((c) => c.url.pathname === '/api/produtos/tipos-habilitados')).toHaveLength(1);
  });
});

describe('<CamposConfiguracoes>: caixas sem a guarda das variações (F2-B34; D44)', () => {
  const VARIACOES: RotuloConfiguracao[] = [
    {
      chave: 'produtos.variacoes_habilitadas',
      rotulo: 'Cadastrar produtos "Com variações"',
      tipo: 'bool',
      bloco: 'Produtos',
    },
  ];

  function montar(terminais: unknown) {
    return simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url, metodo }) => {
        if (url.pathname === '/api/produtos/tipos-habilitados') return { corpo: { tipos: ['simples'] } };
        if (url.pathname === '/api/configuracoes/terminais-sem-guarda-variacoes') return terminais as never;
        if (url.pathname !== '/api/configuracoes') return undefined;
        return metodo === 'GET'
          ? {
              corpo: [
                valor('produtos.variacoes_habilitadas', {
                  valor: false,
                  padrao: false,
                  loja: false,
                  pdv: false,
                }),
              ],
            }
          : { corpo: [] };
      },
    );
  }

  it('ligar com caixa antigo mostra os caixas; Cancelar não grava e "Gravar mesmo assim" grava', async () => {
    const u = userEvent.setup();
    const { chamadas } = montar({
      corpo: {
        versaoMinima: '0.11.0',
        terminais: [
          { id: 't1', lojaNome: 'Loja 1', numeroCaixa: 2, descricao: 'Balcão', versaoApp: '0.10.0' },
          { id: 't2', lojaNome: 'Petiscaria 2', numeroCaixa: 1, descricao: null, versaoApp: null },
        ],
        outrasLojas: 3,
      },
    });
    renderizarComSessao(<CamposConfiguracoes itens={VARIACOES} />);
    await u.click(await screen.findByRole('switch', { name: 'Cadastrar produtos "Com variações"' }));
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    expect(await screen.findByText(/anterior à versão 0\.11\.0/)).toBeInTheDocument();
    expect(screen.getByText('Loja 1 – caixa 02 (Balcão): versão 0.10.0')).toBeInTheDocument();
    expect(screen.getByText('Petiscaria 2 – caixa 01: versão desconhecida')).toBeInTheDocument();
    expect(screen.getByText('E mais 3 caixa(s) de outras lojas, fora do seu acesso')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByText(/anterior à versão/)).not.toBeInTheDocument());
    expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(false);

    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    await u.click(await screen.findByRole('button', { name: 'Gravar mesmo assim' }));
    await waitFor(() => expect(chamadas.filter((c) => c.metodo === 'PUT')).toHaveLength(1));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toEqual({
      lojaId: null,
      valores: { 'produtos.variacoes_habilitadas': true },
    });
  });

  it('só caixas antigos de lojas fora do acesso: avisa pela contagem', async () => {
    const u = userEvent.setup();
    const { chamadas } = montar({ corpo: { versaoMinima: '0.11.0', terminais: [], outrasLojas: 2 } });
    renderizarComSessao(<CamposConfiguracoes itens={VARIACOES} />);
    await u.click(await screen.findByRole('switch', { name: 'Cadastrar produtos "Com variações"' }));
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    expect(await screen.findByText('2 caixa(s) de outras lojas, fora do seu acesso')).toBeInTheDocument();
    expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(false);
  });

  it('a consulta que falha avisa e deixa gravar', async () => {
    const u = userEvent.setup();
    const { chamadas } = montar({ status: 500, corpo: { codigo: 'ERRO_INTERNO', mensagem: 'Falhou' } });
    renderizarComSessao(<CamposConfiguracoes itens={VARIACOES} />);
    await u.click(await screen.findByRole('switch', { name: 'Cadastrar produtos "Com variações"' }));
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    expect(await screen.findByText(/Não foi possível conferir a versão do PDV/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Gravar mesmo assim' }));
    await waitFor(() => expect(chamadas.filter((c) => c.metodo === 'PUT')).toHaveLength(1));
    const consultas = () =>
      chamadas.filter((c) => c.url.pathname === '/api/configuracoes/terminais-sem-guarda-variacoes').length;
    expect(consultas()).toBe(1);
  });
});

describe('Atalhos do PDV', () => {
  it('validarAtalhos: tecla inválida e tecla repetida entre habilitados', () => {
    const r = validarAtalhos([
      { acao: 'pesquisar_produto', tecla: 'f2', habilitado: true, ordem: 1 },
      { acao: 'remover_item', tecla: 'F2', habilitado: true, ordem: 2 },
      { acao: 'tipo_preco', tecla: 'F2', habilitado: false, ordem: 3 },
      { acao: 'gelada', tecla: 'Shift+G', habilitado: true, ordem: 4 },
    ]);
    expect(r.map((l) => l.erro)).toEqual([
      undefined,
      'Tecla já usada em Pesquisar produto',
      undefined,
      expect.stringContaining('inválida'),
    ]);
    expect(r[0]!.tecla).toBe('F2');
  });

  it('não grava com tecla repetida e mostra o erro na linha', async () => {
    const u = userEvent.setup();
    const atalhos: AtalhoPdv[] = [
      { id: 'a', acao: 'pesquisar_produto', tecla: 'F2', habilitado: true, ordem: 1 },
      { id: 'b', acao: 'remover_item', tecla: 'F4', habilitado: true, ordem: 2 },
    ];
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url, metodo }) =>
        url.pathname === '/api/atalhos-pdv' && metodo === 'GET' ? { corpo: atalhos } : undefined,
    );
    renderizarComSessao(<TabelaAtalhos />);
    const campo = await screen.findByRole('textbox', { name: 'Tecla de Remover item' });
    await u.clear(campo);
    await u.type(campo, 'F2');
    await u.click(screen.getByRole('button', { name: 'Gravar atalhos' }));
    expect(await screen.findByText('Tecla já usada em Pesquisar produto')).toBeInTheDocument();
    expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(false);
  });

  it('F3-B13: Concluir venda e Menu de funções não se desligam (a linha antiga desligada grava ligada)', async () => {
    const u = userEvent.setup();
    const atalhos: AtalhoPdv[] = [
      { id: 'a', acao: 'concluir_venda', tecla: 'F10', habilitado: true, ordem: 5 },
      { id: 'b', acao: 'menu_funcoes', tecla: 'F11', habilitado: false, ordem: 26 },
      { id: 'c', acao: 'ajuda', tecla: 'F1', habilitado: true, ordem: 19 },
    ];
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url }) => (url.pathname === '/api/atalhos-pdv' ? { corpo: atalhos } : undefined),
    );
    renderizarComSessao(<TabelaAtalhos />);
    const concluir = await screen.findByRole('switch', { name: 'Habilitar Concluir venda' });
    const funcoes = screen.getByRole('switch', { name: 'Habilitar Menu de funções' });
    expect(concluir).toBeDisabled();
    expect(concluir).toBeChecked();
    expect(funcoes).toBeDisabled();
    expect(funcoes).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Habilitar Ajuda' })).toBeEnabled();
    expect(
      screen.getByText(/Concluir venda e Menu de\s+funções não podem ser desabilitadas/),
    ).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Gravar atalhos' }));
    await waitFor(() => expect(chamadas.filter((c) => c.metodo === 'PUT')).toHaveLength(1));
    const put = chamadas.find((c) => c.metodo === 'PUT')!;
    const corpo = put.corpo as { itens: Array<{ acao: string; habilitado: boolean }> };
    expect(corpo.itens.find((i) => i.acao === 'menu_funcoes')!.habilitado).toBe(true);
  });

  it('F3-B13: avisa a versão do caixa que aplica a tabela e recusa o Ctrl+Alt+T do tema', async () => {
    simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url, metodo }) =>
        url.pathname === '/api/atalhos-pdv' && metodo === 'GET'
          ? { corpo: [{ id: 'a', acao: 'ajuda', tecla: 'F1', habilitado: true, ordem: 19 }] }
          : undefined,
    );
    renderizarComSessao(<TabelaAtalhos />);
    expect(await screen.findByText(/a partir do PDV 0\.14\.0/)).toBeInTheDocument();
    const r = validarAtalhos([{ acao: 'ajuda', tecla: 'ctrl+alt+t', habilitado: true, ordem: 19 }]);
    expect(r[0]!.erro).toContain('inválida');
  });
});

describe('<Configuracoes> com alteração sem gravar (README do ERP › decisão 115)', () => {
  it('trocar de aba pergunta antes; continuar mantém a edição', async () => {
    const u = userEvent.setup();
    const chave = ABA_GERAL.find((i) => i.tipo === 'bool')!;
    simularApi(...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }), ({ url }) =>
      url.pathname === '/api/configuracoes'
        ? { corpo: [valor(chave.chave, { valor: false, padrao: false })] }
        : undefined,
    );
    const { router } = renderizarComSessao(
      <Configuracoes />,
      '/cadastros/configuracoes/geral',
      'cadastros/configuracoes/:aba?',
    );
    const campo = await screen.findByRole('switch', { name: chave.rotulo });
    await u.click(campo);
    await u.click(screen.getByRole('tab', { name: 'Parâmetros' }));
    expect(await screen.findByText('Descartar alterações?')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Continuar editando' }));
    expect(router.state.location.pathname).toBe('/cadastros/configuracoes/geral');
    expect(campo).toBeChecked();
    await u.click(screen.getByRole('tab', { name: 'Parâmetros' }));
    await u.click(await screen.findByRole('button', { name: 'Descartar' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/cadastros/configuracoes/parametros'));
    // A pendência acabou com a aba descartada.
    await u.click(screen.getByRole('tab', { name: 'Geral' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/cadastros/configuracoes/geral'));
  }, 30_000);
});

describe('<Configuracoes> templates de documentos (F3-B55)', () => {
  it('aba Orçamentos lista os templates de orçamento; a aba Vendas, os da venda e do recibo', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url }) =>
        url.pathname === '/api/templates-documentos' || url.pathname === '/api/configuracoes'
          ? { corpo: [] }
          : undefined,
    );
    renderizarComSessao(
      <Configuracoes />,
      '/cadastros/configuracoes/orcamentos',
      'cadastros/configuracoes/:aba?',
    );
    expect(await screen.findByText('Templates de orçamento')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        chamadas.some(
          (c) =>
            c.url.pathname === '/api/templates-documentos' &&
            c.url.searchParams.get('tipos') === 'orcamento_logado,orcamento_nao_logado',
        ),
      ).toBe(true),
    );
    await u.click(screen.getByRole('tab', { name: 'Vendas' }));
    expect(await screen.findByText('Templates de impressão da venda e do recibo')).toBeInTheDocument();
  }, 30_000);

  it('a edição do template sem gravar entra no aviso da aba (decisão 115)', async () => {
    const u = userEvent.setup();
    const id = '01928f3a-0000-7000-8000-0000000000b1';
    const recibo = {
      id,
      tipo: 'recibo_venda',
      nome: 'Recibo de venda',
      descricao: null,
      formato: 'texto',
      lojaId: null,
      lojaNome: null,
      padrao: true,
      ativo: true,
      versao: 1,
    };
    simularApi(...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }), ({ url }) => {
      if (url.pathname === '/api/templates-documentos')
        return { corpo: url.searchParams.get('tipos')?.includes('recibo_venda') ? [recibo] : [] };
      if (url.pathname === `/api/templates-documentos/${id}`) {
        return {
          corpo: {
            ...recibo,
            assunto: null,
            conteudo: 'Total: {{venda.total}}',
            criadoEm: '2026-12-01T12:00:00.000Z',
            atualizadoEm: '2026-12-01T12:00:00.000Z',
            atualizadoPorNome: null,
          },
        };
      }
      if (url.pathname === '/api/configuracoes' || url.pathname.startsWith('/api/lojas'))
        return { corpo: [] };
      return undefined;
    });
    const { router } = renderizarComSessao(
      <Configuracoes />,
      '/cadastros/configuracoes/vendas',
      'cadastros/configuracoes/:aba?',
    );
    await u.click(await screen.findByRole('button', { name: 'Editar' }));
    const nome = await screen.findByRole('textbox', { name: 'Nome' });
    await u.type(nome, ' 2');
    await u.click(screen.getByRole('tab', { name: 'Orçamentos' }));
    expect(await screen.findByText('Descartar alterações?')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Continuar editando' }));
    expect(router.state.location.pathname).toBe('/cadastros/configuracoes/vendas');
    expect(screen.getByRole('textbox', { name: 'Nome' })).toHaveValue('Recibo de venda 2');
    await u.click(screen.getByRole('tab', { name: 'Orçamentos' }));
    await u.click(await screen.findByRole('button', { name: 'Descartar' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/cadastros/configuracoes/orcamentos'));
  }, 30_000);
});

describe('<CamposConfiguracoes>: os avisos do orçamento no caixa (F3-B74; PDV 24.1)', () => {
  const ORCAMENTO: RotuloConfiguracao = {
    chave: 'pdv.orcamento_pdv',
    rotulo: 'Orçamento PDV',
    tipo: 'bool',
    bloco: 'PDV',
  };
  const SOLICITA: RotuloConfiguracao = {
    chave: 'vendas.solicita_id_orcamento',
    rotulo: 'Solicita o número do orçamento ao iniciar a venda',
    tipo: 'bool',
    bloco: 'Vendas',
  };
  const aviso = () => document.querySelector('[data-aviso="pergunta-sem-orcamento"]');

  it('a tecla do F9 ocupada: o aviso diz qual ação a usa e o botão abre a tabela de atalhos', async () => {
    const u = userEvent.setup();
    simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url, metodo }) =>
        url.pathname === '/api/configuracoes'
          ? metodo === 'GET'
            ? { corpo: [valor(ORCAMENTO.chave, { valor: false, padrao: false })] }
            : {
                corpo: [
                  valor(ORCAMENTO.chave, {
                    valor: true,
                    padrao: false,
                    valorEmpresa: true,
                    atalhoOcupado: { tecla: 'F9', acao: 'tabela_precos' },
                  }),
                ],
              }
          : undefined,
    );
    const { router } = renderizarComSessao(<CamposConfiguracoes itens={[ORCAMENTO]} />);
    await u.click(await screen.findByRole('switch', { name: 'Orçamento PDV' }));
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    expect(await screen.findByText('O atalho do orçamento não foi ligado')).toBeInTheDocument();
    expect(screen.getByText(/a tecla F9 está em uso por "Tabela de preços"/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Abrir a tabela de atalhos' }));
    await waitFor(() => expect(screen.queryByText('O atalho do orçamento não foi ligado')).toBeNull());
    // O botão leva à aba PDV com a âncora da tabela (não só fecha o aviso).
    expect(router.state.location.pathname).toBe('/cadastros/configuracoes/pdv');
    expect(router.state.location.hash).toBe('#tabela-atalhos');
  });

  it('a tabela de atalhos aberta pela âncora rola até ela quando a lista carrega', async () => {
    const rolar = vi.spyOn(window.HTMLElement.prototype, 'scrollIntoView');
    try {
      const atalhos: AtalhoPdv[] = [
        { id: 'a', acao: 'pesquisar_produto', tecla: 'F2', habilitado: true, ordem: 1 },
      ];
      simularApi(...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }), ({ url }) =>
        url.pathname === '/api/atalhos-pdv' ? { corpo: atalhos } : undefined,
      );
      const comAncora = renderizarComSessao(<TabelaAtalhos />, '/cadastros/configuracoes/pdv#tabela-atalhos');
      await screen.findByRole('textbox', { name: 'Tecla de Pesquisar produto' });
      await waitFor(() => expect(rolar).toHaveBeenCalled());
      expect(rolar.mock.contexts[0]).toHaveProperty('id', 'tabela-atalhos');

      // Sem a âncora, a tabela não rola sozinha.
      comAncora.unmount();
      rolar.mockClear();
      renderizarComSessao(<TabelaAtalhos />, '/cadastros/configuracoes/pdv');
      await screen.findByRole('textbox', { name: 'Tecla de Pesquisar produto' });
      expect(rolar).not.toHaveBeenCalled();
    } finally {
      rolar.mockRestore();
    }
  });

  it('a tecla livre: grava sem o aviso', async () => {
    const u = userEvent.setup();
    simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url, metodo }) =>
        url.pathname === '/api/configuracoes'
          ? metodo === 'GET'
            ? { corpo: [valor(ORCAMENTO.chave, { valor: false, padrao: false })] }
            : { corpo: [valor(ORCAMENTO.chave, { valor: true, padrao: false, valorEmpresa: true })] }
          : undefined,
    );
    renderizarComSessao(<CamposConfiguracoes itens={[ORCAMENTO]} />);
    await u.click(await screen.findByRole('switch', { name: 'Orçamento PDV' }));
    await u.click(screen.getByRole('button', { name: 'Gravar' }));
    expect(await screen.findByText('Configurações gravadas')).toBeInTheDocument();
    expect(screen.queryByText('O atalho do orçamento não foi ligado')).toBeNull();
  });

  it('"Solicita o número" ligada com "Orçamento PDV" desligada (de outra aba): avisa que a pergunta não aparece', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }),
      ({ url }) =>
        url.pathname === '/api/configuracoes'
          ? url.searchParams.get('grupos') === 'pdv'
            ? { corpo: [valor(ORCAMENTO.chave, { valor: false, padrao: false })] }
            : { corpo: [valor(SOLICITA.chave, { valor: false, padrao: false })] }
          : undefined,
    );
    renderizarComSessao(<CamposConfiguracoes itens={[SOLICITA]} />);
    const campo = await screen.findByRole('switch', { name: SOLICITA.rotulo });
    expect(aviso()).toBeNull();
    // Ligar na tela (ainda sem gravar) já mostra o aviso: é o que vai valer.
    await u.click(campo);
    await waitFor(() => expect(aviso()).not.toBeNull());
    expect(aviso()!.textContent).toContain('"Orçamento PDV" está desligada na empresa');
    expect(chamadas.some((c) => c.url.searchParams.get('grupos') === 'pdv')).toBe(true);
  });

  it('na loja: a chave em vigor da loja (herdada ou própria) decide o aviso', async () => {
    simularApi(...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }), ({ url }) =>
      url.pathname === '/api/configuracoes'
        ? {
            corpo: [
              // Na empresa ligada, mas a loja personalizou desligada.
              valor(ORCAMENTO.chave, { valor: false, padrao: false, valorEmpresa: true, valorLoja: false }),
              valor(SOLICITA.chave, { valor: true, padrao: false, valorEmpresa: true }),
            ],
          }
        : undefined,
    );
    renderizarComSessao(<CamposConfiguracoes itens={[ORCAMENTO, SOLICITA]} lojaId={LOJA} />);
    await screen.findByRole('switch', { name: SOLICITA.rotulo });
    await waitFor(() => expect(aviso()).not.toBeNull());
    expect(aviso()!.textContent).toContain('desligada nesta loja');
  });

  it('as duas ligadas: sem o aviso', async () => {
    simularApi(...rotasSessao({ permissoes: ['configuracoes.ver', 'configuracoes.editar'] }), ({ url }) =>
      url.pathname === '/api/configuracoes'
        ? {
            corpo: [
              valor(ORCAMENTO.chave, { valor: true, padrao: false, valorEmpresa: true }),
              valor(SOLICITA.chave, { valor: true, padrao: false, valorEmpresa: true }),
            ],
          }
        : undefined,
    );
    renderizarComSessao(<CamposConfiguracoes itens={[ORCAMENTO, SOLICITA]} />);
    await screen.findByRole('switch', { name: SOLICITA.rotulo });
    expect(aviso()).toBeNull();
  });
});
