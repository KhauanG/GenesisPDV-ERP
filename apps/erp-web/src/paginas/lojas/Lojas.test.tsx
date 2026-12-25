import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { corpoLoja, FormularioLoja, LOJA_VAZIA, PARAMETROS_LOJA } from './Lojas';

afterEach(() => vi.unstubAllGlobals());

const ESTOQUE_CD = '01928f3a-0000-7000-8000-0000000000e1';

const rotasBase = [
  ({ url }: { url: URL }) =>
    url.pathname === '/api/referencias/ufs' ? { corpo: [{ sigla: 'PR', nome: 'Paraná' }] } : undefined,
  ({ url }: { url: URL }) =>
    url.pathname === '/api/referencias/municipios'
      ? { corpo: [{ codigoIbge: 4106902, nome: 'Curitiba', uf: 'PR' }] }
      : undefined,
  ({ url }: { url: URL }) =>
    url.pathname === '/api/utilitarios/cep/80010000'
      ? {
          corpo: {
            cep: '80010000',
            logradouro: 'Rua XV',
            complemento: null,
            bairro: 'Centro',
            uf: 'PR',
            municipioIbge: 4106902,
            municipioNome: 'Curitiba',
          },
        }
      : undefined,
  ({ url }: { url: URL }) =>
    url.pathname === '/api/estoques'
      ? {
          corpo: {
            itens: [
              {
                id: ESTOQUE_CD,
                codigo: 1,
                nome: 'CD - Estoque Ice Beer',
                tipo: 'deposito',
                lojaId: null,
                lojaNome: null,
                ativo: true,
                versao: 1,
              },
            ],
            total: 1,
            pagina: 1,
            tamanho: 'todos',
          },
        }
      : undefined,
];

async function preencher(u: ReturnType<typeof userEvent.setup>, nome: string) {
  await u.type(await screen.findByRole('textbox', { name: /^Nome( \*)?$/ }), nome);
  await u.type(screen.getByLabelText(/^CNPJ/), '11.222.333/0001-81');
  await u.type(screen.getByLabelText(/^Razão social/), `${nome} Ltda`);
  await u.type(screen.getByLabelText(/^Fantasia/), nome);
  await u.type(screen.getByLabelText(/^CEP/), '80010000');
  await u.click(screen.getByRole('button', { name: 'Buscar CEP' }));
  await waitFor(() => expect(screen.getByRole('combobox', { name: /^Cidade/ })).toHaveValue('Curitiba'));
  await u.type(screen.getByLabelText(/^Número/), '100');
}

describe('<FormularioLoja> – assistente de primeira configuração (MD 7.13)', () => {
  it('nova loja cria o estoque homônimo: manda estoqueId nulo e o nome do estoque', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['lojas.ver', 'lojas.criar', 'lojas.editar_pix', 'estoques.ver'] }),
      ...rotasBase,
      ({ url, metodo }) =>
        metodo === 'POST' && url.pathname === '/api/lojas'
          ? { status: 422, corpo: { codigo: 'VALIDACAO', mensagem: 'x', campos: {} } }
          : undefined,
    );
    renderizarComSessao(<FormularioLoja />);
    expect(await screen.findByText(/Primeira configuração da loja/)).toBeInTheDocument();
    await preencher(u, 'Loja 1 - Hermes');
    await u.type(screen.getByLabelText('Nome do estoque'), 'Estoque Hermes');
    // PIX do recebedor (implantação I5): a chave e o nome vão para o BR Code do caixa.
    await u.type(screen.getByLabelText(/^Chave PIX/), 'pix@icebeer.com.br');
    await u.type(screen.getByLabelText(/^Nome do recebedor/), 'ICE BEER HERMES');
    await u.click(screen.getByRole('button', { name: /Salvar/ }));
    await waitFor(() =>
      expect(chamadas.some((c) => c.metodo === 'POST' && c.url.pathname === '/api/lojas')).toBe(true),
    );
    const corpo = chamadas.find((c) => c.metodo === 'POST' && c.url.pathname === '/api/lojas')!.corpo;
    expect(corpo).toMatchObject({
      nome: 'Loja 1 - Hermes',
      estoqueId: null,
      nomeEstoque: 'Estoque Hermes',
      municipioIbge: 4106902,
      cep: '80010000',
      tipo: 'ponto_venda',
      usaPdv: true,
      nfceAmbiente: 2,
      chavePix: 'pix@icebeer.com.br',
      pixNomeRecebedor: 'ICE BEER HERMES',
    });
  }, 30_000);

  it('CD: tipo Depósito/CD desliga o PDV e usa o estoque "deposito" escolhido', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['lojas.ver', 'lojas.criar', 'estoques.ver'] }),
      ...rotasBase,
      ({ url, metodo }) =>
        metodo === 'POST' && url.pathname === '/api/lojas'
          ? { status: 422, corpo: { codigo: 'VALIDACAO', mensagem: 'x', campos: {} } }
          : undefined,
    );
    renderizarComSessao(<FormularioLoja />);
    await preencher(u, 'CD Ice Beer');
    await u.click(screen.getByRole('combobox', { name: /^Tipo/ }));
    await u.click(await screen.findByRole('option', { name: 'Depósito / CD', hidden: true }));
    expect(screen.getByRole('switch', { name: 'Usa PDV nesta loja' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Usa PDV nesta loja' })).toBeDisabled();
    await u.click(screen.getByRole('radio', { name: 'Usar um local de estoque já cadastrado' }));
    await u.click(screen.getByRole('combobox', { name: /^Estoque/ }));
    await u.click(await screen.findByRole('option', { name: 'CD - Estoque Ice Beer (CD)', hidden: true }));
    await u.click(screen.getByRole('button', { name: /Salvar/ }));
    await waitFor(() =>
      expect(chamadas.some((c) => c.metodo === 'POST' && c.url.pathname === '/api/lojas')).toBe(true),
    );
    expect(chamadas.find((c) => c.metodo === 'POST' && c.url.pathname === '/api/lojas')!.corpo).toMatchObject(
      {
        tipo: 'deposito',
        usaPdv: false,
        estoqueId: ESTOQUE_CD,
        nomeEstoque: null,
        chavePix: null,
      },
    );
  }, 30_000);

  it('sem lojas.editar_pix o recebedor do PIX fica travado (o resto da loja, não)', async () => {
    simularApi(...rotasSessao({ permissoes: ['lojas.ver', 'lojas.criar', 'estoques.ver'] }), ...rotasBase);
    renderizarComSessao(<FormularioLoja />);
    expect(await screen.findByRole('textbox', { name: /^Nome( \*)?$/ })).toBeEnabled();
    expect(screen.getByLabelText(/^Chave PIX/)).toBeDisabled();
    expect(screen.getByLabelText(/^Nome do recebedor/)).toBeDisabled();
    expect(screen.getByLabelText(/^Cidade do recebedor/)).toBeDisabled();
    expect(screen.getByText(/Lojas: Alterar o recebedor do PIX/)).toBeInTheDocument();
  });

  it('sem lojas.criar o formulário fica somente leitura', async () => {
    simularApi(...rotasSessao({ permissoes: ['lojas.ver'] }), ...rotasBase);
    renderizarComSessao(<FormularioLoja />);
    expect(await screen.findByText(/Somente leitura/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Salvar/ })).not.toBeInTheDocument();
  });
});

describe('<FormularioLoja> – Anexos (ERP 10.3.4; F2-B43)', () => {
  const LOJA = '01928f3a-0000-7000-8000-0000000000a1';
  const LOGO = '01928f3a-0000-7000-8000-0000000000f1';
  const CUPOM_MONO = {
    tipoMime: 'image/png',
    tamanhoBytes: 90,
    sha256: 'c'.repeat(64),
    largura: 576,
    altura: 120,
  };
  const detalhe = {
    id: LOJA,
    versao: 7,
    criadoEm: '2026-11-01T12:00:00.000Z',
    atualizadoEm: '2026-11-01T12:00:00.000Z',
    atualizadoPorNome: 'MARIA',
    codigo: 1,
    nome: 'Loja 1',
    tipo: 'ponto_venda',
    razaoSocial: 'Loja 1 Ltda',
    nomeFantasia: 'Loja 1',
    cnpj: '11222333000181',
    ie: null,
    inscricaoMunicipal: null,
    telefone: null,
    celular: null,
    email: null,
    estoqueId: ESTOQUE_CD,
    estoqueNome: 'CD - Estoque Ice Beer',
    cep: '80010000',
    logradouro: 'Rua XV',
    numero: '100',
    complemento: null,
    bairro: 'Centro',
    uf: 'PR',
    municipioIbge: 4106902,
    municipioNome: 'Curitiba',
    fusoHorario: 'America/Sao_Paulo',
    fraseRodapeCupom: null,
    ordem: 0,
    ativa: true,
    usaPdv: true,
    usaMenuDigital: false,
    treino: false,
    chavePublica: null,
    chavePix: null,
    pixNomeRecebedor: null,
    pixCidadeRecebedor: null,
    regime: null,
    tipoEmissao: 'nao_fiscal',
    nfceAmbiente: 2,
    nfeSerie: null,
    nfcePrazoCancelamentoMin: 30,
    nfceValorExigeIdentificacao: '10000.00',
    logotipoArquivoId: null,
    fotoArquivoId: null,
    contaCaixaId: null,
    nfeProximoNumero: null,
  };

  it('enviar o logotipo põe o id no cadastro, que vai no Salvar da loja', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({ permissoes: ['lojas.ver', 'lojas.editar', 'estoques.ver'] }),
      ...rotasBase,
      ({ url, metodo }) =>
        metodo === 'GET' && url.pathname === `/api/lojas/${LOJA}` ? { corpo: detalhe } : undefined,
      ({ url, metodo }) =>
        metodo === 'POST' && url.pathname === '/api/arquivos'
          ? {
              status: 201,
              corpo: {
                id: LOGO,
                categoria: 'logotipo',
                entidade: 'lojas',
                lojaId: LOJA,
                nomeOriginal: 'logo.png',
                tipoMime: 'image/png',
                tamanhoBytes: 8,
                sha256: 'a'.repeat(64),
                variantes: { cupom_mono: CUPOM_MONO },
                criadoEm: '2026-11-11T12:00:00.000Z',
              },
            }
          : undefined,
      ({ url, metodo }) =>
        metodo === 'PUT' && url.pathname === `/api/lojas/${LOJA}`
          ? { status: 422, corpo: { codigo: 'VALIDACAO', mensagem: 'x', campos: {} } }
          : undefined,
    );
    const { container } = renderizarComSessao(
      <FormularioLoja />,
      `/cadastros/lojas/${LOJA}/anexos`,
      'cadastros/lojas/:id/:aba?',
    );
    expect(await screen.findByText('Logotipo')).toBeInTheDocument();
    expect(screen.getByText('Foto da loja')).toBeInTheDocument();
    // A dica diz que o logotipo sai no cupom do caixa (F3-B25); o limite vem do shared. O aviso de "envie de novo"
    // aparece só para o logotipo sem a `cupom_mono` (o teste abaixo), não na dica.
    expect(screen.getByText(/^Sai no cupom do caixa em preto e branco.*até 1 MB$/)).toBeInTheDocument();
    expect(screen.queryByText(/envie-o de novo/)).not.toBeInTheDocument();
    expect(screen.getByText(/A fachada, para o menu digital; .*até 2 MB$/)).toBeInTheDocument();
    const [logotipo] = container.querySelectorAll('input[type="file"]');
    const png = new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'logo.png', {
      type: 'image/png',
    });
    await u.upload(logotipo as HTMLInputElement, png);
    await waitFor(() =>
      expect(chamadas.some((c) => c.metodo === 'POST' && c.url.pathname === '/api/arquivos')).toBe(true),
    );
    const post = chamadas.find((c) => c.metodo === 'POST' && c.url.pathname === '/api/arquivos')!;
    expect(post.url.search).toBe(`?destino=loja_logotipo&lojaId=${LOJA}`);
    // O envio já gerou a `cupom_mono`: sem aviso, e as variantes vêm da resposta do envio (sem pedir o cadastro).
    expect(screen.queryByText(/envie-o de novo/)).not.toBeInTheDocument();
    expect(chamadas.some((c) => c.metodo === 'GET' && c.url.pathname === `/api/arquivos/${LOGO}`)).toBe(
      false,
    );
    await u.click(await screen.findByRole('button', { name: /Salvar/ }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toMatchObject({
      versao: 7,
      logotipoArquivoId: LOGO,
      fotoArquivoId: null,
    });
  }, 30_000);

  it('Parâmetros: a edição fica ao trocar de aba, e o Salvar grava a loja e os parâmetros (decisão 115)', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(
      ...rotasSessao({
        permissoes: ['lojas.ver', 'lojas.editar', 'configuracoes.ver', 'configuracoes.editar'],
      }),
      ...rotasBase,
      ({ url, metodo, corpo }) =>
        url.pathname === `/api/lojas/${LOJA}`
          ? { corpo: metodo === 'PUT' ? { ...detalhe, ...(corpo as object), versao: 8 } : detalhe }
          : undefined,
      ({ url, metodo }) =>
        url.pathname === '/api/configuracoes'
          ? {
              corpo:
                metodo === 'PUT'
                  ? []
                  : [
                      {
                        chave: 'pdv.fechamento_cego',
                        valor: true,
                        valorEmpresa: true,
                        valorLoja: true,
                        padrao: true,
                        loja: true,
                        pdv: true,
                        segredo: false,
                        lojasSobrepondo: 0,
                      },
                    ],
            }
          : undefined,
    );
    renderizarComSessao(
      <FormularioLoja />,
      `/cadastros/lojas/${LOJA}/parametros`,
      'cadastros/lojas/:id/:aba?',
    );
    const parametro = PARAMETROS_LOJA.find((i) => i.chave === 'pdv.fechamento_cego')!;
    await u.click(await screen.findByRole('switch', { name: parametro.rotulo }));
    await u.click(screen.getByRole('tab', { name: 'Dados Gerais' }));
    expect(screen.queryByText('Descartar alterações?')).not.toBeInTheDocument();
    await u.type(await screen.findByRole('textbox', { name: /^Nome( \*)?$/ }), ' Centro');
    await u.click(screen.getByRole('button', { name: /Salvar/ }));
    await waitFor(() => expect(chamadas.filter((c) => c.metodo === 'PUT')).toHaveLength(2));
    const [loja, parametros] = chamadas.filter((c) => c.metodo === 'PUT');
    expect(loja!.corpo).toMatchObject({ nome: 'Loja 1 Centro', versao: 7 });
    expect(parametros!.corpo).toEqual({ lojaId: LOJA, valores: { 'pdv.fechamento_cego': false } });
  }, 30_000);

  /** O cadastro do logotipo gravado na loja (`GET /api/arquivos/:id`), com as variantes dadas. */
  const rotaInfoLogotipo =
    (variantes: Record<string, unknown>) =>
    ({ url, metodo }: { url: URL; metodo: string }) =>
      metodo === 'GET' && url.pathname === `/api/arquivos/${LOGO}`
        ? {
            corpo: {
              id: LOGO,
              categoria: 'logotipo',
              entidade: 'lojas',
              lojaId: LOJA,
              nomeOriginal: 'logo.png',
              tipoMime: 'image/png',
              tamanhoBytes: 8,
              sha256: 'a'.repeat(64),
              variantes,
              criadoEm: '2026-11-11T12:00:00.000Z',
            },
          }
        : undefined;

  it.each([
    ['sem a cupom_mono (enviado antes da atualização), avisa para enviar de novo', {}, true],
    ['com a cupom_mono, sem aviso', { cupom_mono: CUPOM_MONO }, false],
  ])(
    'logotipo gravado %s (F3-B25)',
    async (_nome, variantes, avisa) => {
      const { chamadas } = simularApi(
        ...rotasSessao({ permissoes: ['lojas.ver', 'lojas.editar', 'estoques.ver'] }),
        ...rotasBase,
        ({ url, metodo }) =>
          metodo === 'GET' && url.pathname === `/api/lojas/${LOJA}`
            ? { corpo: { ...detalhe, logotipoArquivoId: LOGO } }
            : undefined,
        rotaInfoLogotipo(variantes),
      );
      renderizarComSessao(<FormularioLoja />, `/cadastros/lojas/${LOJA}/anexos`, 'cadastros/lojas/:id/:aba?');
      expect(await screen.findByText('Logotipo')).toBeInTheDocument();
      await waitFor(() =>
        expect(chamadas.some((c) => c.metodo === 'GET' && c.url.pathname === `/api/arquivos/${LOGO}`)).toBe(
          true,
        ),
      );
      if (avisa) expect(await screen.findByText(/envie-o de novo/)).toBeInTheDocument();
      else {
        // Espera a resposta chegar à tela antes de conferir que o aviso não está lá.
        await waitFor(() => expect(screen.queryByText('Carregando…')).not.toBeInTheDocument());
        expect(screen.queryByText(/envie-o de novo/)).not.toBeInTheDocument();
      }
    },
    30_000,
  );
});

describe('corpoLoja', () => {
  it('na alteração não manda o modo do estoque; série vazia vira nula', () => {
    const c = corpoLoja(
      { ...LOJA_VAZIA, estoqueId: ESTOQUE_CD, nfeSerie: '', municipioIbge: '4106902', cep: '80010-000' },
      false,
    );
    expect(c).toMatchObject({
      estoqueId: ESTOQUE_CD,
      nfeSerie: null,
      municipioIbge: 4106902,
      cep: '80010000',
    });
    expect(c).not.toHaveProperty('nomeEstoque');
    expect(c).not.toHaveProperty('modoEstoque');
    expect(c).toMatchObject({ logotipoArquivoId: null, fotoArquivoId: null });
    // A loja nova não tem Anexos (o envio leva o id da loja).
    expect(corpoLoja(LOJA_VAZIA, true)).not.toHaveProperty('logotipoArquivoId');
  });
});
