import { modulosCode128B, type ValeEmitidoErp } from '@genesis/shared';
import { notifications } from '@mantine/notifications';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { imprimirVale, svgCode128Vale } from './CancelarVenda';

/**
 * O vale impresso pelo navegador no cancelamento pelo ERP (F3-B50; D230): o conteúdo do vale do caixa (`LayoutVale`:
 * o Code128 do código, a frase de bloqueio e o rodapé da loja), todo texto escapado (a janela `about:blank` é da mesma
 * origem e alcança o `opener`) e o aviso quando o navegador bloqueia a janela.
 */

vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

afterEach(() => vi.restoreAllMocks());

const VALE: ValeEmitidoErp = {
  id: 'vale1',
  codigo: 'VC010000000003',
  valor: '80.00',
  validade: '2027-03-26',
  conferencia: '4821',
  lojaNome: 'Loja 1 - Centro & Cia',
  pessoaNome: '<img src=x onerror="alert(1)">',
  emitidoEm: '2026-12-26T15:00:00.000Z',
  fraseBloqueio: 'Não é válido como dinheiro',
  rodape: 'Volte sempre\nTrocas em até 30 dias',
};

/** Uma janela de impressão simulada que guarda o que foi escrito nela. */
function janelaSimulada() {
  const escrito: string[] = [];
  const janela = {
    document: { write: (t: string) => void escrito.push(t), close: vi.fn() },
    focus: vi.fn(),
    print: vi.fn(),
    close: vi.fn(),
  };
  vi.spyOn(window, 'open').mockReturnValue(janela as unknown as Window);
  return { janela, escrito: () => escrito.join('') };
}

describe('imprimirVale (F3-B50)', () => {
  it('escreve o vale com o Code128, a frase de bloqueio, o rodapé e os dígitos, com o texto escapado; imprime e fecha', () => {
    const { janela, escrito } = janelaSimulada();
    imprimirVale(VALE);
    const doc = escrito();
    expect(doc).toContain(`data-modulos="${modulosCode128B(VALE.codigo)}"`);
    expect(doc).toContain('<b>Não é válido como dinheiro</b>');
    expect(doc).toContain('Volte sempre\nTrocas em até 30 dias');
    expect(doc).toContain('Conferência: <b>4821</b>');
    expect(doc).toContain('R$ 80,00');
    // O nome do cliente e o da loja entram escapados: nenhuma tag nova na janela.
    expect(doc).not.toContain('<img');
    expect(doc).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(doc).toContain('Loja 1 - Centro &amp; Cia');
    expect(janela.print).toHaveBeenCalledOnce();
    expect(janela.close).toHaveBeenCalledOnce();
  });

  it('sem frase, rodapé nem conferência: só o que a loja configurou', () => {
    const { escrito } = janelaSimulada();
    imprimirVale({ ...VALE, fraseBloqueio: null, rodape: null, conferencia: null, pessoaNome: null });
    const doc = escrito();
    expect(doc).not.toContain('class="centro"');
    expect(doc).not.toContain('Conferência');
    expect(doc).not.toContain('Cliente:');
  });

  it('a janela bloqueada pelo navegador: avisa para liberar os pop-ups', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    imprimirVale(VALE);
    expect(notifications.show).toHaveBeenCalledWith(
      expect.objectContaining({ color: 'red', message: expect.stringMatching(/Libere os pop-ups/) }),
    );
  });

  it('o SVG do código: as barras pelos módulos do Code128, com a zona de silêncio', () => {
    const svg = svgCode128Vale('VC010000000003');
    const modulos = modulosCode128B('VC010000000003');
    const barras = modulos.match(/1+/g)!;
    expect(svg.match(/<rect /g)).toHaveLength(barras.length);
    expect(svg).toContain(`viewBox="0 0 ${modulos.length + 20} 10"`);
    expect(svg).toContain('<rect x="10" y="0"');
  });
});

describe('imprimirVale do vale-troca (F3-B59)', () => {
  it('o vale da devolução no ERP sai com o título VALE-TROCA; o do cancelamento, VALE-COMPRA', () => {
    const { escrito } = janelaSimulada();
    imprimirVale({ ...VALE, tipo: 'vale_troca' });
    expect(escrito()).toContain('<h1>VALE-TROCA</h1>');
    vi.restoreAllMocks();
    const outra = janelaSimulada();
    imprimirVale({ ...VALE, tipo: 'vale_compra' });
    expect(outra.escrito()).toContain('<h1>VALE-COMPRA</h1>');
  });
});
