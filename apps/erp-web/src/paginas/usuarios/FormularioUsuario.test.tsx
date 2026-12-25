import type { EstoqueResumo, UsuarioDetalhe } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { FormularioUsuario } from './FormularioUsuario';

afterEach(() => vi.unstubAllGlobals());

const LOJAS = [
  { id: '01928f3a-0000-7000-8000-000000000001', codigo: 1, nome: 'Loja 1', ativa: true },
  { id: '01928f3a-0000-7000-8000-000000000002', codigo: 2, nome: 'Petiscaria 2', ativa: true },
];

const estoque = (id: string, nome: string, lojaId: string | null, ativo = true): EstoqueResumo => ({
  id,
  codigo: 1,
  nome,
  tipo: lojaId ? 'loja' : 'deposito',
  lojaId,
  lojaNome: lojaId ? 'Loja' : null,
  ativo,
  versao: 1,
});

// A API devolve só os estoques permitidos ao editor (decisão 149): o da Petiscaria 2 não vem.
const ESTOQUES = [
  estoque('01928f3a-0000-7000-8000-0000000000e1', 'Estoque Loja 1', LOJAS[0]!.id),
  estoque('01928f3a-0000-7000-8000-0000000000e3', 'CD - Estoque Ice Beer', null),
];

/** O campo de digitação de um MultiSelect (o rótulo também nomeia a lista de opções). */
const campoDe = (rotulo: string) => screen.getAllByLabelText(rotulo).find((e) => e.tagName === 'INPUT')!;

/** Pílulas (valores escolhidos) de um MultiSelect, pelo rótulo do campo. */
function pilulas(rotulo: string): string[] {
  const campo = campoDe(rotulo);
  const raiz = campo.closest('.mantine-MultiSelect-root') ?? campo.parentElement!.parentElement!;
  return [...raiz.querySelectorAll('.mantine-Pill-label')].map((p) => p.textContent ?? '');
}

describe('<FormularioUsuario> estoques permitidos', () => {
  it('lista só os estoques que a API permite e, ao marcar a loja, o estoque dela entra junto', async () => {
    const usuario = userEvent.setup();
    simularApi(
      ...rotasSessao({ permissoes: ['usuarios.criar', 'estoques.ver'], lojas: LOJAS, todasLojas: true }),
      ({ url }) =>
        url.pathname === '/api/estoques'
          ? { corpo: { itens: ESTOQUES, total: ESTOQUES.length, pagina: 1, tamanho: 'todos' } }
          : undefined,
    );
    renderizarComSessao(<FormularioUsuario />, '/cadastros/usuarios/novo', 'cadastros/usuarios/novo');
    await screen.findAllByLabelText('Estoques permitidos');
    const estoques = campoDe('Estoques permitidos');
    expect(
      screen.getByText('Só estes estoques são vistos e movimentados (inclusive o CD).'),
    ).toBeInTheDocument();
    await usuario.click(estoques);
    await screen.findByRole('option', { name: 'CD - Estoque Ice Beer', hidden: true });
    const lista = screen
      .getAllByLabelText('Estoques permitidos')
      .find((e) => e.getAttribute('role') === 'listbox')!;
    expect(
      within(lista)
        .getAllByRole('option', { hidden: true })
        .map((o) => o.textContent),
    ).toEqual(['Estoque Loja 1', 'CD - Estoque Ice Beer']);
    expect(pilulas('Estoques permitidos')).toEqual([]);

    await usuario.click(campoDe('Lojas permitidas'));
    await usuario.click(await screen.findByRole('option', { name: '1 - Loja 1', hidden: true }));
    await waitFor(() => expect(pilulas('Estoques permitidos')).toEqual(['Estoque Loja 1']));
    // A Petiscaria 2 não tem estoque visível ao editor: nada entra; o CD só entra se o gerente escolher.
    await usuario.click(campoDe('Lojas permitidas'));
    await usuario.click(await screen.findByRole('option', { name: '2 - Petiscaria 2', hidden: true }));
    await waitFor(() => expect(pilulas('Lojas permitidas')).toEqual(['1 - Loja 1', '2 - Petiscaria 2']));
    expect(pilulas('Estoques permitidos')).toEqual(['Estoque Loja 1']);
  });
});

const USUARIO_ID = '01928f3a-0000-7000-8000-0000000000a1';
const LOJA3_INATIVO = '01928f3a-0000-7000-8000-0000000000e4';
/** Estoque do usuário que a API não devolve ao editor (fora dos estoques permitidos dele). */
const OCULTO = '01928f3a-0000-7000-8000-0000000000e9';

function usuarioDetalhe(parcial: Partial<UsuarioDetalhe> = {}): UsuarioDetalhe {
  return {
    id: USUARIO_ID,
    codigo: 7,
    nome: 'JOAO CAIXA',
    login: 'joao',
    email: null,
    ativo: true,
    master: false,
    perfilId: null,
    perfilNome: null,
    limiteDescontoPct: '0.0000',
    comissaoPct: '0.0000',
    telefone: null,
    cpf: null,
    rg: null,
    admissao: null,
    demissao: null,
    salario: null,
    cep: null,
    logradouro: null,
    numero: null,
    complemento: null,
    bairro: null,
    uf: null,
    municipioIbge: null,
    municipioNome: null,
    vendedor: false,
    entregador: false,
    tecnico: false,
    pdvUtilitario: false,
    comandaEletronica: false,
    totem: true,
    observacoes: null,
    lojas: [LOJAS[0]!.id],
    estoques: [ESTOQUES[0]!.id, LOJA3_INATIVO, OCULTO],
    pinDefinido: false,
    senhaProvisoria: false,
    bloqueadoAte: null,
    ultimoLoginEm: null,
    criadoEm: '2026-11-01T12:00:00.000Z',
    atualizadoEm: '2026-11-01T12:00:00.000Z',
    atualizadoPorNome: null,
    versao: 4,
    ...parcial,
  };
}

describe('<FormularioUsuario> edição: estoques inativos e fora do alcance do editor', () => {
  function simular(detalhe: UsuarioDetalhe) {
    const comInativo = [...ESTOQUES, estoque(LOJA3_INATIVO, 'Estoque Loja 3', null, false)];
    return simularApi(
      ...rotasSessao({ permissoes: ['usuarios.editar', 'estoques.ver'], lojas: LOJAS, todasLojas: true }),
      ({ url }) =>
        url.pathname === '/api/estoques'
          ? { corpo: { itens: comInativo, total: comInativo.length, pagina: 1, tamanho: 'todos' } }
          : undefined,
      ({ url, metodo, corpo }) =>
        url.pathname === `/api/usuarios/${USUARIO_ID}`
          ? metodo === 'PUT'
            ? { corpo: { usuario: { ...detalhe, ...(corpo as object), versao: detalhe.versao + 1 } } }
            : { corpo: detalhe }
          : undefined,
    );
  }

  it('o inativo do usuário aparece "(inativo)" e fica; o oculto é contado e continua no PUT', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = simular(usuarioDetalhe());
    renderizarComSessao(<FormularioUsuario />, `/cadastros/usuarios/${USUARIO_ID}`, 'cadastros/usuarios/:id');
    await waitFor(() =>
      expect(pilulas('Estoques permitidos')).toEqual(['Estoque Loja 1', 'Estoque Loja 3 (inativo)']),
    );
    // Só o que a API não devolve ao editor conta como "sem acesso"; o inativo não.
    expect(
      screen.getByText(
        'Só estes estoques são vistos e movimentados (inclusive o CD). 1 estoque(s) a que você não tem acesso continuam liberados.',
      ),
    ).toBeInTheDocument();
    // A busca traz ativos e inativos; o inativo que o usuário não tem não é oferecido.
    expect(chamadas.find((c) => c.url.pathname === '/api/estoques')!.url.searchParams.get('situacao')).toBe(
      'todos',
    );

    await usuario.click(campoDe('Estoques permitidos'));
    await usuario.click(await screen.findByRole('option', { name: 'CD - Estoque Ice Beer', hidden: true }));
    await waitFor(() =>
      expect(pilulas('Estoques permitidos')).toEqual([
        'Estoque Loja 1',
        'Estoque Loja 3 (inativo)',
        'CD - Estoque Ice Beer',
      ]),
    );
    await usuario.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    const put = chamadas.find((c) => c.metodo === 'PUT')!;
    expect(new Set((put.corpo as { estoques: string[] }).estoques)).toEqual(
      new Set([ESTOQUES[0]!.id, LOJA3_INATIVO, OCULTO, ESTOQUES[1]!.id]),
    );
  });

  it('com tudo ao alcance do editor não há aviso, e tirar o inativo o retira', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = simular(usuarioDetalhe({ estoques: [ESTOQUES[0]!.id, LOJA3_INATIVO] }));
    renderizarComSessao(<FormularioUsuario />, `/cadastros/usuarios/${USUARIO_ID}`, 'cadastros/usuarios/:id');
    await waitFor(() =>
      expect(pilulas('Estoques permitidos')).toEqual(['Estoque Loja 1', 'Estoque Loja 3 (inativo)']),
    );
    expect(
      screen.getByText('Só estes estoques são vistos e movimentados (inclusive o CD).'),
    ).toBeInTheDocument();
    const raiz = campoDe('Estoques permitidos').closest('.mantine-MultiSelect-root')!;
    const pilula = [...raiz.querySelectorAll('.mantine-Pill-root')].find((p) =>
      p.textContent?.includes('(inativo)'),
    )!;
    await usuario.click(pilula.querySelector('button')!);
    await waitFor(() => expect(pilulas('Estoques permitidos')).toEqual(['Estoque Loja 1']));
    await usuario.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect((chamadas.find((c) => c.metodo === 'PUT')!.corpo as { estoques: string[] }).estoques).toEqual([
      ESTOQUES[0]!.id,
    ]);
  });

  it('no próprio cadastro, a demissão e o totem ficam travados (a API recusa: trancariam o próprio acesso)', async () => {
    simular(usuarioDetalhe({ totem: false }));
    const { unmount } = renderizarComSessao(
      <FormularioUsuario />,
      `/cadastros/usuarios/${USUARIO_ID}`,
      'cadastros/usuarios/:id',
    );
    await screen.findByDisplayValue('JOAO CAIXA');
    expect(screen.getByLabelText(/É totem/)).toBeEnabled();
    unmount();
    const eu = '01928f3a-7c1e-7b2d-9a40-5e2f1c3d4b5a';
    const abrirProprio = async (parcial: Partial<UsuarioDetalhe>) => {
      simularApi(
        ...rotasSessao({ permissoes: ['usuarios.editar'], lojas: LOJAS, todasLojas: true }),
        ({ url }) =>
          url.pathname === `/api/usuarios/${eu}`
            ? { corpo: usuarioDetalhe({ id: eu, totem: false, ...parcial }) }
            : undefined,
      );
      const tela = renderizarComSessao(
        <FormularioUsuario />,
        `/cadastros/usuarios/${eu}`,
        'cadastros/usuarios/:id',
      );
      await screen.findByDisplayValue('JOAO CAIXA');
      expect(screen.getByLabelText(/É totem/)).toBeDisabled();
      return tela;
    };
    for (const parcial of [{}, { master: true }, { demissao: '2027-01-31' }]) {
      const tela = await abrirProprio(parcial);
      expect(screen.getByLabelText('Demissão')).toBeDisabled();
      tela.unmount();
    }
    // O Master com a demissão marcada pode limpá-la (se for o único, ninguém mais poderia).
    await abrirProprio({ master: true, demissao: '2027-01-31' });
    expect(screen.getByLabelText('Demissão')).toBeEnabled();
    expect(screen.getByText('No seu cadastro só dá para limpar a data')).toBeInTheDocument();
  });

  it('o Master não tem o campo (vê todos os estoques)', async () => {
    simular(usuarioDetalhe({ master: true, totem: false }));
    renderizarComSessao(<FormularioUsuario />, `/cadastros/usuarios/${USUARIO_ID}`, 'cadastros/usuarios/:id');
    await screen.findByDisplayValue('JOAO CAIXA');
    expect(screen.queryByLabelText('Estoques permitidos')).not.toBeInTheDocument();
  });
});

describe('<FormularioUsuario> crachá (F3-B27)', () => {
  it('"Imprimir crachá" abre o crachá do usuário em aba nova', async () => {
    const usuario = userEvent.setup();
    const abrir = vi.spyOn(window, 'open').mockImplementation(() => null);
    simularApi(...rotasSessao({ permissoes: ['usuarios.ver'], lojas: LOJAS }), ({ url }) =>
      url.pathname === `/api/usuarios/${USUARIO_ID}` ? { corpo: usuarioDetalhe() } : undefined,
    );
    renderizarComSessao(<FormularioUsuario />, `/cadastros/usuarios/${USUARIO_ID}`, 'cadastros/usuarios/:id');
    await usuario.click(await screen.findByRole('button', { name: 'Imprimir crachá' }));
    expect(abrir).toHaveBeenCalledWith(`/cadastros/usuarios/${USUARIO_ID}/cracha?imprimir=1`, '_blank');
    abrir.mockRestore();
  });
});

describe('<FormularioUsuario> ajustes de permissão e ações com a edição aberta', () => {
  function simular() {
    let u = usuarioDetalhe({ estoques: [], lojas: [] });
    let ajustes: Array<{ permissao: string; efeito: string }> = [];
    return simularApi(
      ...rotasSessao({
        permissoes: ['usuarios.editar', 'usuarios.permissoes'],
        lojas: LOJAS,
        todasLojas: true,
      }),
      ({ url, metodo, corpo }) => {
        const caminho = `/api/usuarios/${USUARIO_ID}`;
        if (url.pathname === caminho) {
          if (metodo !== 'PUT') return { corpo: u };
          if ((corpo as { versao: number }).versao !== u.versao)
            return { status: 409, corpo: { codigo: 'CONFLITO_VERSAO', mensagem: 'x' } };
          u = { ...u, ...(corpo as object), versao: u.versao + 1 };
          return { corpo: { usuario: u } };
        }
        if (url.pathname === `${caminho}/pin`) {
          u = { ...u, pinDefinido: true, versao: u.versao + 1 };
          return { status: 204 };
        }
        if (url.pathname === `${caminho}/permissoes`) {
          if (metodo === 'PUT') {
            if ((corpo as { versao: number }).versao !== u.versao)
              return { status: 409, corpo: { codigo: 'CONFLITO_VERSAO', mensagem: 'x' } };
            ajustes = (corpo as { ajustes: typeof ajustes }).ajustes;
            u = { ...u, versao: u.versao + 1 };
          }
          return { corpo: { master: false, doPerfil: [], ajustes, efetivas: [], versao: u.versao } };
        }
        return undefined;
      },
    );
  }
  const abrir = (aba = '') =>
    renderizarComSessao(
      <FormularioUsuario />,
      `/cadastros/usuarios/${USUARIO_ID}${aba}`,
      'cadastros/usuarios/:id/:aba?',
    );
  /** Concede a primeira permissão da aba Menus. */
  async function ajustar(usuario: ReturnType<typeof userEvent.setup>) {
    const editor = await screen.findByText(/0 ajuste\(s\) individual\(is\)/);
    const painel = editor.closest('[role="tabpanel"]') as HTMLElement;
    const conceder = painel.querySelector<HTMLElement>('table button, table input[type="checkbox"]')!;
    await usuario.click(conceder);
    await screen.findByText(/1 ajuste\(s\) individual\(is\)/);
  }

  it('trocar de aba mantém os ajustes, e o Salvar os grava junto com os dados', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = simular();
    abrir('/menus');
    await ajustar(usuario);
    await usuario.click(screen.getByRole('tab', { name: 'Dados Gerais' }));
    // A troca de aba do mesmo registro não pergunta nada.
    expect(screen.queryByText('Descartar alterações?')).not.toBeInTheDocument();
    const nome = await screen.findByRole('textbox', { name: /^Nome/ });
    await usuario.type(nome, ' SOUZA');
    await usuario.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(chamadas.filter((c) => c.metodo === 'PUT')).toHaveLength(2));
    const [dados, permissoes] = chamadas.filter((c) => c.metodo === 'PUT');
    expect(dados!.corpo).toMatchObject({ nome: 'JOAO CAIXA SOUZA', versao: 4 });
    expect(permissoes!.url.pathname).toBe(`/api/usuarios/${USUARIO_ID}/permissoes`);
    // A versão que o PUT dos dados acabou de subir.
    expect(permissoes!.corpo).toMatchObject({
      versao: 5,
      ajustes: [{ efeito: expect.any(String) as string }],
    });
    expect(await screen.findByText('Permissões gravadas')).toBeInTheDocument();
  }, 30_000);

  it('sair com ajustes por gravar pergunta antes; só com eles, o Salvar não regrava os dados', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = simular();
    abrir('/menus');
    await ajustar(usuario);
    await usuario.click(screen.getByRole('button', { name: 'Voltar' }));
    expect(await screen.findByText('Descartar alterações?')).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: 'Continuar editando' }));
    await usuario.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.filter((c) => c.metodo === 'PUT').map((c) => c.url.pathname)).toEqual([
      `/api/usuarios/${USUARIO_ID}/permissoes`,
    ]);
  }, 30_000);

  it('gravar o PIN não apaga o que foi digitado, e o Salvar vai com a versão que o PIN subiu', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = simular();
    abrir();
    const nome = await screen.findByRole('textbox', { name: /^Nome/ });
    await waitFor(() => expect(nome).toHaveValue('JOAO CAIXA'));
    await usuario.type(nome, ' SOUZA');
    await usuario.click(screen.getByRole('button', { name: 'Definir PIN' }));
    await usuario.type(await screen.findByLabelText('Novo PIN'), '739154');
    await usuario.type(screen.getByLabelText('Confirme o PIN'), '739154');
    await usuario.click(screen.getByRole('button', { name: 'Gravar PIN' }));
    expect(await screen.findByRole('button', { name: 'Trocar PIN' })).toBeInTheDocument();
    expect(nome).toHaveValue('JOAO CAIXA SOUZA');
    await usuario.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Registro gravado')).toBeInTheDocument();
    expect(chamadas.filter((c) => c.metodo === 'PUT').at(-1)!.corpo).toMatchObject({
      nome: 'JOAO CAIXA SOUZA',
      versao: 5,
    });
  }, 30_000);
});
