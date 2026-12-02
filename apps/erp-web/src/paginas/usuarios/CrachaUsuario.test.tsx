import { type ConferenciaCracha, modulosCode128B, type UsuarioDetalhe } from '@genesis/shared';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi, type RespostaFalsa } from '../../teste/utilidades';
import { CodigoBarras, CrachaUsuarioImpressao } from './CrachaUsuario';

afterEach(() => vi.unstubAllGlobals());

/** Mais que os 300 ms em que a página chama a impressão depois de desenhar o crachá. */
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ID = '01928f3a-0000-7000-8000-0000000000a1';

const detalhe = (parcial: Partial<UsuarioDetalhe> = {}) =>
  ({
    id: ID,
    codigo: 12,
    nome: 'ANA TESTE',
    login: 'ana',
    ativo: true,
    perfilNome: 'Encarregado',
    ...parcial,
  }) as UsuarioDetalhe;

const SEM_CONFLITO: RespostaFalsa = {
  corpo: { conteudo: 'U12', conflito: null } satisfies ConferenciaCracha,
};
const conflito = (c: ConferenciaCracha['conflito']): RespostaFalsa => ({
  corpo: { conteudo: 'U12', conflito: c } satisfies ConferenciaCracha,
});

function simular(usuario: UsuarioDetalhe, cracha: RespostaFalsa = SEM_CONFLITO) {
  return simularApi(...rotasSessao({ permissoes: ['usuarios.ver'] }), ({ url }) =>
    url.pathname === `/api/usuarios/${ID}`
      ? { corpo: usuario }
      : url.pathname === `/api/usuarios/${ID}/cracha`
        ? cracha
        : undefined,
  );
}

const abrir = (imprimir = false) =>
  renderizarComSessao(
    <CrachaUsuarioImpressao />,
    `/cadastros/usuarios/${ID}/cracha${imprimir ? '?imprimir=1' : ''}`,
    'cadastros/usuarios/:id/cracha',
  );

describe('<CrachaUsuarioImpressao> (F3-B27)', () => {
  it('o cartão com o nome, o código, o perfil e o Code128 U + código, sem avisos', async () => {
    const { chamadas } = simular(detalhe());
    abrir();
    expect(await screen.findByText('ANA TESTE')).toBeInTheDocument();
    expect(screen.getByText('Código 12 · Encarregado')).toBeInTheDocument();
    expect(screen.getByText('U12')).toBeInTheDocument();
    const barras = screen.getByTestId('codigo-barras');
    expect(barras.getAttribute('data-modulos')).toBe(modulosCode128B('U12'));
    expect(barras).toHaveAccessibleName('Código de barras U12');
    // O conflito vem da conferência da API (entre todos os usuários), não da listagem (decisão 240 da API).
    await waitFor(() =>
      expect(chamadas.some((c) => c.url.pathname === `/api/usuarios/${ID}/cracha`)).toBe(true),
    );
    expect(chamadas.some((c) => c.url.pathname === '/api/usuarios')).toBe(false);
    expect(screen.queryByTestId('cracha-conflito')).not.toBeInTheDocument();
    expect(screen.queryByTestId('cracha-inativo')).not.toBeInTheDocument();
  });

  it('avisa o usuário inativo e o login de outro, que a sessão vê, igual ao texto do crachá', async () => {
    simular(detalhe({ ativo: false }), conflito({ visivel: true, nome: 'OUTRO TESTE', login: 'u12' }));
    abrir();
    expect(await screen.findByTestId('cracha-inativo')).toBeInTheDocument();
    expect(await screen.findByTestId('cracha-conflito')).toHaveTextContent('O login de OUTRO TESTE (u12)');
  });

  it('o conflito com quem a sessão não vê (Master, outra loja): o aviso genérico, sem nome', async () => {
    simular(detalhe(), conflito({ visivel: false }));
    abrir();
    const aviso = await screen.findByTestId('cracha-conflito');
    expect(aviso).toHaveTextContent('Outro usuário da empresa tem o login igual ao texto deste crachá');
    expect(aviso).toHaveTextContent('Peça ao administrador');
  });

  it('com imprimir=1 e sem conflito, a impressão é chamada uma vez só, depois da conferência', async () => {
    const imprimir = vi.fn();
    vi.stubGlobal('print', imprimir);
    const { chamadas } = simular(detalhe());
    abrir(true);
    await waitFor(() => expect(imprimir).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(chamadas.some((c) => c.url.pathname === `/api/usuarios/${ID}/cracha`)).toBe(true);
    await esperar(500);
    expect(imprimir).toHaveBeenCalledTimes(1);
  });

  it('com imprimir=1 e o conflito, não imprime sozinho: o aviso fica na tela e o botão continua', async () => {
    const imprimir = vi.fn();
    vi.stubGlobal('print', imprimir);
    simular(detalhe(), conflito({ visivel: false }));
    abrir(true);
    expect(await screen.findByTestId('cracha-conflito')).toBeInTheDocument();
    await esperar(500);
    expect(imprimir).not.toHaveBeenCalled();
    screen.getByRole('button', { name: 'Imprimir' }).click();
    expect(imprimir).toHaveBeenCalledTimes(1);
  });

  it('com imprimir=1 e a conferência com erro, não imprime sozinho e avisa', async () => {
    const imprimir = vi.fn();
    vi.stubGlobal('print', imprimir);
    simular(detalhe(), { status: 500, corpo: { codigo: 'ERRO_INTERNO', mensagem: 'Falhou.' } });
    abrir(true);
    expect(await screen.findByTestId('cracha-sem-conferencia', {}, { timeout: 3000 })).toBeInTheDocument();
    await esperar(500);
    expect(imprimir).not.toHaveBeenCalled();
  });
});

describe('<CodigoBarras>', () => {
  it('um retângulo por barra, com a zona de silêncio de 10 módulos e a largura em milímetros', () => {
    render(<CodigoBarras texto="U1" />);
    const svg = screen.getByTestId('codigo-barras');
    const modulos = modulosCode128B('U1');
    const barras = [...svg.querySelectorAll('rect')];
    expect(barras.reduce((s, r) => s + Number(r.getAttribute('width')), 0)).toBe(
      [...modulos].filter((m) => m === '1').length,
    );
    expect(barras[0]!.getAttribute('x')).toBe('10');
    expect(svg.getAttribute('viewBox')).toBe(`0 0 ${modulos.length + 20} 10`);
    expect(svg.style.width).toBe(`${((modulos.length + 20) * 0.33).toFixed(2)}mm`);
  });
});
