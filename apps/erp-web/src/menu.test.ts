import { describe, expect, it } from 'vitest';
import { CHAVES_PERMISSOES, PERFIS_PADRAO } from '@genesis/shared';
import { MENU, PR_RELATORIOS, menuVisivel, podeAbrirExportacao } from './menu';

const com = (permissoes: string[]) => (chave: string) => permissoes.includes(chave);
const temExportacao = (permissoes: string[]) =>
  menuVisivel(com(permissoes))
    .flatMap((g) => g.itens)
    .some((i) => i.rota === '/produtos/exportacao');

describe('menu: Produtos › Exportação (ERP 8.5; README do ERP › decisão 74)', () => {
  it('aparece para quem exporta produtos ou clientes, com a mesma regra da tela e da API', () => {
    expect(temExportacao(['produtos.ver', 'produtos.exportar'])).toBe(true);
    // `relatorios.exportar` vale como a de exportar (ERP 3.1), com o ver do cadastro.
    expect(temExportacao(['produtos.ver', 'relatorios.exportar'])).toBe(true);
    // Só clientes (o perfil Financeiro: pessoas.ver e relatorios.exportar, sem produtos).
    expect(temExportacao(['pessoas.ver', 'relatorios.exportar'])).toBe(true);
    expect(temExportacao(['pessoas.ver', 'pessoas.exportar'])).toBe(true);
  });

  it('some sem o ver do cadastro ou sem a permissão de exportar', () => {
    expect(temExportacao(['produtos.exportar'])).toBe(false);
    expect(temExportacao(['produtos.ver'])).toBe(false);
    expect(temExportacao(['pessoas.exportar', 'relatorios.exportar'])).toBe(false);
    expect(podeAbrirExportacao(com(['produtos.ver', 'pessoas.ver']))).toBe(false);
  });
});

describe('menu: Produtos › Promoções (ERP 8.8; F3-B3)', () => {
  const temPromocoes = (permissoes: Iterable<string>) => {
    const lista = [...permissoes];
    return menuVisivel(com(lista))
      .flatMap((g) => g.itens)
      .some((i) => i.rota === '/produtos/promocoes');
  };

  it('segue `promocoes.ver`, não mais `produtos.ver`', () => {
    expect(temPromocoes(['promocoes.ver'])).toBe(true);
    expect(temPromocoes(['produtos.ver'])).toBe(false);
    expect(temPromocoes(['produtos.ver', 'produtos.editar'])).toBe(false);
  });

  it('aparece para os perfis padrão que editam produtos (o que a migração 0031 garante nos personalizados)', () => {
    for (const p of PERFIS_PADRAO) {
      expect(temPromocoes(p.permissoes), p.chaveSistema).toBe(p.permissoes.includes('produtos.editar'));
    }
  });

  it('toda permissão do menu existe no catálogo', () => {
    for (const item of MENU.flatMap((g) => g.itens))
      expect(CHAVES_PERMISSOES.has(item.permissao), item.rota).toBe(true);
  });
});

describe('menu: Relatórios › Vendas › Curva ABC (ERP 16.17; REL-B10)', () => {
  it('a Curva ABC (REL-B10) aparece só com relatorios.curva_abc, a chave própria do catálogo', () => {
    const item = MENU.flatMap((g) => g.itens).find((i) => i.rota === '/relatorios/curva-abc')!;
    expect(item).toMatchObject({
      secao: 'Vendas',
      rotulo: 'Curva ABC',
      permissao: 'relatorios.curva_abc',
      pronto: true,
    });
    expect(CHAVES_PERMISSOES.has('relatorios.curva_abc')).toBe(true);
    const tem = (permissoes: string[]) =>
      menuVisivel(com(permissoes))
        .flatMap((g) => g.itens)
        .some((i) => i.rota === '/relatorios/curva-abc');
    expect(tem(['relatorios.curva_abc'])).toBe(true);
    expect(tem(['relatorios.produtos_vendidos', 'vendas.ver_lucro'])).toBe(false);
    // O Gerente a recebe pelo prefixo `relatorios.`; o Financeiro, não.
    const perfil = (c: string) => [...PERFIS_PADRAO.find((p) => p.chaveSistema === c)!.permissoes];
    expect(tem(perfil('gerente'))).toBe(true);
    expect(tem(perfil('financeiro'))).toBe(false);
  });
});

describe('menu: Relatórios do dia a dia (D10, D131; REL-B11, README do ERP › decisão 108)', () => {
  const relatorios = MENU.find((g) => g.chave === 'relatorios')!.itens;
  /** Os 9 da D10, na ordem: os 8 de Relatórios e a Auditoria (em Relatórios › Administração). */
  const DA_D10 = [
    '/relatorios/vendas-geral',
    '/relatorios/produtos-vendidos',
    '/relatorios/fechamento-caixa',
    '/relatorios/sangria-reforco',
    '/relatorios/vendas-forma-pagamento',
    '/relatorios/evolucao-vendas',
    '/relatorios/produtos-clientes',
    '/auditoria',
    '/relatorios/curva-abc',
  ];

  it('os 9 relatórios da D10 estão prontos, com a fase do PR', () => {
    for (const rota of DA_D10) {
      const item = relatorios.find((i) => i.rota === rota);
      expect(item, rota).toBeDefined();
      expect(item!.pronto, rota).toBe(true);
      expect(item!.fase, rota).toBe(PR_RELATORIOS);
    }
    expect(
      relatorios
        .filter((i) => i.fase === PR_RELATORIOS)
        .map((i) => i.rota)
        .sort(),
    ).toEqual([...DA_D10].sort());
    expect(relatorios.find((i) => i.rota === '/auditoria')!.secao).toBe('Administração');
    expect(relatorios.filter((i) => i.secao !== 'Administração' && DA_D10.includes(i.rota))).toHaveLength(8);
  });

  it('os 4 de fora mostram o aviso com a fase certa, e nenhum item de DRE', () => {
    const naoProntos = relatorios.filter((i) => !i.pronto);
    expect(Object.fromEntries(naoProntos.map((i) => [i.rota, i.fase]))).toEqual({
      '/relatorios/financeiro-geral': 'Depois da Fase 4', // D145
      '/relatorios/comissao': 'Quando a loja usar vendedor', // D10-1 (A), D28
      '/relatorios/produtos-vendedor': 'Quando a loja usar vendedor',
      '/relatorios/recibos-cupons': 'Fase 3F', // D133
    });
    // D145: a DRE fica só no roadmap (um item sem `pronto` seria mais uma tela "Em construção").
    const todos = MENU.flatMap((g) => g.itens);
    expect(todos.filter((i) => /\bdre\b|resultado do m/i.test(`${i.rota} ${i.rotulo}`))).toEqual([]);
  });

  it('as permissões dos relatórios existem no catálogo, e o Administrador vê o grupo inteiro', () => {
    for (const item of relatorios) expect(CHAVES_PERMISSOES.has(item.permissao), item.rota).toBe(true);
    const admin = [...PERFIS_PADRAO.find((p) => p.chaveSistema === 'administrador')!.permissoes];
    const visiveis = menuVisivel(com(admin)).find((g) => g.chave === 'relatorios')!.itens;
    expect(visiveis.map((i) => i.rota)).toEqual(relatorios.map((i) => i.rota));
  });
});
