/**
 * Árvore de menus e rotas do ERP (ERP 5.4). `fase` = quando a tela é entregue (a fase do roadmap, o PR que a
 * adiantou ou a condição de que ela depende); enquanto ela não existe, a rota mostra o aviso "Em construção" com a
 * previsão. Item sem a permissão de acesso não aparece; grupo sem itens visíveis também não (ERP 5.1).
 */
export interface ItemMenu {
  rotulo: string;
  rota: string;
  /** Permissão de acesso (`*.ver` na maioria); com `acesso`, é a que a tela "Sem permissão" cita. */
  permissao: string;
  /** Acesso que não cabe numa permissão só (ex.: a Exportação, de produtos ou de clientes): vale no lugar de `permissao`. */
  acesso?: (pode: (chave: string) => boolean) => boolean;
  /** A previsão do "Em construção" ("Previsão: {fase}."): "Fase 5", "Depois da Fase 4", "Quando a loja usar vendedor". */
  fase: string;
  /** Rótulo do subgrupo dentro de RELATÓRIOS. */
  secao?: string;
  /** Tela já entregue: a rota é atendida por uma página própria, não pelo "Em construção". */
  pronto?: boolean;
}

export interface GrupoMenu {
  chave: string;
  rotulo: string;
  icone: 'inicio' | 'pessoas' | 'produtos' | 'cadastros' | 'estoque' | 'financeiro' | 'vendas' | 'relatorios';
  itens: ItemMenu[];
}

/**
 * Exportação do catálogo (ERP 8.5, ERP 3.1; decisão 74): o ver do cadastro com a exportação dele ou a dos relatórios,
 * a mesma regra da API (`garantirAcessoCadastro`).
 */
export function podeExportarCadastro(
  pode: (chave: string) => boolean,
  recurso: 'produtos' | 'pessoas',
): boolean {
  return pode(`${recurso}.ver`) && (pode(`${recurso}.exportar`) || pode('relatorios.exportar'));
}

/** A tela Produtos › Exportação abre para quem exporta produtos ou clientes. */
export const podeAbrirExportacao = (pode: (chave: string) => boolean): boolean =>
  podeExportarCadastro(pode, 'produtos') || podeExportarCadastro(pode, 'pessoas');

/** A importação das contas em aberto (F4-B11; F4-Q13 = D306): o "Criar" de contas a receber ou de contas a pagar. */
export const podeImportarContas = (pode: (chave: string) => boolean): boolean =>
  pode('contas_receber.criar') || pode('contas_pagar.criar');

const rel = (secao: string, rotulo: string, nome: string, fase: string): ItemMenu => ({
  secao,
  rotulo,
  rota: `/relatorios/${nome}`,
  permissao: `relatorios.${nome.replace(/-/g, '_')}`,
  fase,
});

/**
 * Os relatórios da D10 (os 8 de Relatórios e a Auditoria) entregues no PR "Relatórios do dia a dia" (D131; REL-B11,
 * README do ERP › decisão 108). O `fase` dos itens que ficam no "Em construção" é a previsão que a tela mostra
 * ("Previsão: …"), não só o número de uma fase.
 */
export const PR_RELATORIOS = 'PR Relatórios do dia a dia';
const QUANDO_USAR_VENDEDOR = 'Quando a loja usar vendedor';

export const MENU: GrupoMenu[] = [
  {
    chave: 'inicio',
    rotulo: 'Início',
    icone: 'inicio',
    itens: [{ rotulo: 'Dashboard', rota: '/', permissao: 'dashboard.ver', fase: 'Fase 1', pronto: true }],
  },
  {
    chave: 'pessoas',
    rotulo: 'Pessoas',
    icone: 'pessoas',
    itens: [
      { rotulo: 'Pessoas', rota: '/pessoas', permissao: 'pessoas.ver', fase: 'Fase 1', pronto: true },
      {
        rotulo: 'Importação de clientes',
        rota: '/pessoas/importacao',
        permissao: 'pessoas.importar',
        fase: 'Fase 1',
        pronto: true,
      },
    ],
  },
  {
    chave: 'produtos',
    rotulo: 'Produtos',
    icone: 'produtos',
    itens: [
      {
        rotulo: 'Cadastro de produtos',
        rota: '/produtos',
        permissao: 'produtos.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      {
        rotulo: 'Cadastro em massa',
        rota: '/produtos/cadastro-em-massa',
        permissao: 'produtos.cadastro_massa',
        fase: 'Fase 2',
        pronto: true,
      },
      {
        rotulo: 'Categorias',
        rota: '/produtos/categorias',
        permissao: 'categorias.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      {
        rotulo: 'Exportação',
        rota: '/produtos/exportacao',
        permissao: 'produtos.exportar',
        acesso: podeAbrirExportacao,
        fase: 'Fase 2',
        pronto: true,
      },
      {
        rotulo: 'Importação',
        rota: '/produtos/importacao',
        permissao: 'produtos.importar',
        fase: 'Fase 1',
        pronto: true,
      },
      { rotulo: 'Marcas', rota: '/produtos/marcas', permissao: 'marcas.ver', fase: 'Fase 1', pronto: true },
      {
        rotulo: 'Grupos de preço por quantidade',
        rota: '/produtos/grupos-preco',
        permissao: 'grupos_preco.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      // Fase 3, F3-B3: `promocoes.ver` (ERP 11.4), antes `produtos.ver`; a migração 0031 a deu a quem editava produtos
      // (README da API › decisão 222). A tela é do F3-B34.
      {
        rotulo: 'Promoções',
        rota: '/produtos/promocoes',
        permissao: 'promocoes.ver',
        fase: 'Fase 3',
        pronto: true,
      },
      {
        rotulo: 'Restrições de horário de venda',
        rota: '/produtos/restricoes-horario',
        permissao: 'restricoes_horario.ver',
        fase: 'Fase 1',
        pronto: true,
      },
    ],
  },
  {
    chave: 'cadastros',
    rotulo: 'Cadastros',
    icone: 'cadastros',
    itens: [
      {
        rotulo: 'Configurações',
        rota: '/cadastros/configuracoes',
        permissao: 'configuracoes.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      {
        rotulo: 'Empresa',
        rota: '/cadastros/empresa',
        permissao: 'empresa.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      {
        rotulo: 'Formas de Pagamento',
        rota: '/cadastros/formas-pagamento',
        permissao: 'formas_pagamento.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      { rotulo: 'Lojas', rota: '/cadastros/lojas', permissao: 'lojas.ver', fase: 'Fase 1', pronto: true },
      {
        rotulo: 'Usuários',
        rota: '/cadastros/usuarios',
        permissao: 'usuarios.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      {
        rotulo: 'Perfis de acesso',
        rota: '/cadastros/perfis',
        permissao: 'perfis.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      {
        rotulo: 'PDVs / Terminais',
        rota: '/cadastros/pdvs',
        permissao: 'terminais.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      // Implantação do piloto (I5): só leitura, com a permissão de administração que o gerente já tem.
      {
        rotulo: 'Implantação › Prontidão da loja',
        rota: '/cadastros/implantacao/prontidao',
        permissao: 'configuracoes.ver',
        fase: 'Implantação',
        pronto: true,
      },
      {
        rotulo: 'Integrações',
        rota: '/cadastros/integracoes',
        permissao: 'configuracoes.editar_integracoes',
        fase: 'Fase 7',
      },
    ],
  },
  {
    chave: 'estoque',
    rotulo: 'Estoque',
    icone: 'estoque',
    itens: [
      {
        rotulo: 'Locais de estoque',
        rota: '/estoque/locais',
        permissao: 'estoques.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      {
        rotulo: 'Acerto de Estoque',
        rota: '/estoque/acertos',
        permissao: 'estoque_acertos.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      {
        rotulo: 'Saldos de estoque',
        rota: '/estoque/saldos',
        permissao: 'estoque_saldos.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      {
        rotulo: 'Recebimento manual de produtos',
        rota: '/estoque/recebimentos',
        permissao: 'recebimentos.ver',
        fase: 'Fase 2',
        pronto: true,
      },
      {
        rotulo: 'Recebimento de NFe',
        rota: '/estoque/notas-entrada',
        permissao: 'notas_entrada.ver',
        fase: 'Fase 2',
        pronto: true,
      },
      {
        rotulo: 'Tipo de Estoque',
        rota: '/estoque/tipos',
        permissao: 'tipos_estoque.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      {
        rotulo: 'Transferência de estoque',
        rota: '/estoque/transferencias',
        permissao: 'transferencias.ver',
        fase: 'Fase 2',
        pronto: true,
      },
    ],
  },
  {
    chave: 'financeiro',
    rotulo: 'Financeiro',
    icone: 'financeiro',
    itens: [
      {
        rotulo: 'Contas a Pagar',
        rota: '/financeiro/contas-pagar',
        permissao: 'contas_pagar.ver',
        fase: 'Fase 4',
        pronto: true,
      },
      {
        rotulo: 'Contas a Receber',
        rota: '/financeiro/contas-receber',
        permissao: 'contas_receber.ver',
        fase: 'Fase 4',
        pronto: true,
      },
      {
        rotulo: 'Importação de contas',
        rota: '/financeiro/importacao-contas',
        permissao: 'contas_receber.criar',
        acesso: podeImportarContas,
        fase: 'Fase 4',
        pronto: true,
      },
      {
        rotulo: 'Download de XML',
        rota: '/financeiro/download-xml',
        permissao: 'fiscal.download_xml',
        fase: 'Fase 3F',
      },
      {
        rotulo: 'Contas correntes',
        rota: '/financeiro/contas-correntes',
        permissao: 'contas_correntes.ver',
        fase: 'Fase 4',
        pronto: true,
      },
      {
        rotulo: 'Plano de contas',
        rota: '/financeiro/plano-contas',
        permissao: 'plano_contas.ver',
        fase: 'Fase 4',
        pronto: true,
      },
      {
        rotulo: 'Fechamento de caixa',
        rota: '/financeiro/fechamentos-caixa',
        permissao: 'fechamentos_caixa.ver',
        fase: 'Fase 1',
        pronto: true,
      },
    ],
  },
  {
    chave: 'vendas',
    rotulo: 'Vendas',
    icone: 'vendas',
    itens: [
      {
        rotulo: 'Orçamentos',
        rota: '/vendas/orcamentos',
        permissao: 'orcamentos.ver',
        fase: 'Fase 3',
        pronto: true,
      },
      {
        rotulo: 'Reforço de caixa',
        rota: '/vendas/reforcos',
        permissao: 'movimentos_caixa.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      {
        rotulo: 'Sangria',
        rota: '/vendas/sangrias',
        permissao: 'movimentos_caixa.ver',
        fase: 'Fase 1',
        pronto: true,
      },
      { rotulo: 'Vendas', rota: '/vendas', permissao: 'vendas.ver', fase: 'Fase 1', pronto: true },
      // F3-B50 (README do ERP › decisão 121): os vales emitidos pelos caixas e pelo ERP, com o extrato.
      { rotulo: 'Vales', rota: '/vendas/vales', permissao: 'vendas.ver', fase: 'Fase 3', pronto: true },
    ],
  },
  {
    chave: 'relatorios',
    rotulo: 'Relatórios',
    icone: 'relatorios',
    itens: [
      // F2-B41 (README do ERP › decisão 75).
      { ...rel('Produtos', 'Produtos geral', 'produtos-geral', 'Fase 2'), pronto: true },
      // F2-B42 (README do ERP › decisão 76).
      { ...rel('Produtos', 'Histórico de produtos', 'historico-produtos', 'Fase 2'), pronto: true },
      { ...rel('Produtos', 'NCMs inválidos', 'ncm-invalidos', 'Fase 2'), pronto: true },
      // F2-B38 (README do ERP › decisão 72): de quem vê o cadastro, como o filtro "EAN duplicado" da listagem.
      {
        ...rel('Produtos', 'EAN duplicado', 'ean-duplicado', 'Fase 2'),
        permissao: 'produtos.ver',
        pronto: true,
      },
      // F2-B31 (README do ERP › decisão 66).
      { ...rel('Estoque', 'Estoque Atual', 'estoque-atual', 'Fase 2'), pronto: true },
      // F2-B32 e F2-B33 (README do ERP › decisões 67 e 68): analítica, sintética, exportação e "Ver movimentação".
      { ...rel('Estoque', 'Movimentação', 'movimentacao-estoque', 'Fase 2'), pronto: true },
      // D145: o Financeiro geral (e a DRE, que não entra no menu) dependem das despesas da Fase 4.
      rel('Financeiro', 'Financeiro geral', 'financeiro-geral', 'Depois da Fase 4'),
      // REL-B4 (README do ERP › decisão 101): adiantado no PR "Relatórios do dia a dia" (D131, D10).
      { ...rel('Financeiro', 'Fechamento de caixa', 'fechamento-caixa', PR_RELATORIOS), pronto: true },
      // REL-B5 (README do ERP › decisão 102).
      { ...rel('Financeiro', 'Sangria/Reforço', 'sangria-reforco', PR_RELATORIOS), pronto: true },
      // D10-1 (A) e D28: a loja não usa vendedor; a Comissão e o Produtos x Vendedor esperam por isso.
      rel('Vendas', 'Comissão', 'comissao', QUANDO_USAR_VENDEDOR),
      // REL-B7 (README do ERP › decisão 104): adiantado no PR "Relatórios do dia a dia" (D131, D10).
      { ...rel('Vendas', 'Evolução (gráfico)', 'evolucao-vendas', PR_RELATORIOS), pronto: true },
      // REL-B8 (README do ERP › decisão 105): adiantado no PR "Relatórios do dia a dia" (D131, D10).
      { ...rel('Vendas', 'Produtos x Clientes', 'produtos-clientes', PR_RELATORIOS), pronto: true },
      rel('Vendas', 'Produtos x Vendedor', 'produtos-vendedor', QUANDO_USAR_VENDEDOR),
      // REL-B3 (README do ERP › decisão 100): adiantado no PR "Relatórios do dia a dia" (D131, D10).
      { ...rel('Vendas', 'Produtos vendidos', 'produtos-vendidos', PR_RELATORIOS), pronto: true },
      // D133: sem a NFC-e não há cupom fiscal para comparar.
      rel('Vendas', 'Recibos x Cupons', 'recibos-cupons', 'Fase 3F'),
      // REL-B2 (README do ERP › decisão 99): adiantado no PR "Relatórios do dia a dia" (D131, D10).
      { ...rel('Vendas', 'Vendas geral', 'vendas-geral', PR_RELATORIOS), pronto: true },
      // REL-B6 (README do ERP › decisão 103): adiantado no PR "Relatórios do dia a dia" (D131, D10).
      { ...rel('Vendas', 'Por forma de pagamento', 'vendas-forma-pagamento', PR_RELATORIOS), pronto: true },
      // REL-B10 (README do ERP › decisão 107): a Curva ABC (ERP 16.17, nova; D10-2), com a permissão própria.
      { ...rel('Vendas', 'Curva ABC', 'curva-abc', PR_RELATORIOS), pronto: true },
      // REL-B9 (README do ERP › decisão 106): a tela de Auditoria (ERP 17.3), pela D10.
      {
        secao: 'Administração',
        rotulo: 'Auditoria',
        rota: '/auditoria',
        permissao: 'auditoria.ver',
        fase: PR_RELATORIOS,
        pronto: true,
      },
    ],
  },
];

/** O item abre para quem tem a permissão de acesso (ou passa no `acesso`, quando o item o tem). */
export const podeAcessar = (i: ItemMenu, pode: (chave: string) => boolean): boolean =>
  i.acesso ? i.acesso(pode) : pode(i.permissao);

/** Menu visível para quem tem estas permissões (grupos vazios somem). */
export function menuVisivel(pode: (chave: string) => boolean): GrupoMenu[] {
  return MENU.map((g) => ({ ...g, itens: g.itens.filter((i) => podeAcessar(i, pode)) })).filter(
    (g) => g.itens.length > 0,
  );
}

export const ITENS_MENU: ItemMenu[] = MENU.flatMap((g) => g.itens);

/** Grupo e item da rota atual (para a trilha "Grupo › Página › Registro", ERP 5.1). */
export function localizarRota(caminho: string): { grupo: GrupoMenu; item: ItemMenu } | undefined {
  let melhor: { grupo: GrupoMenu; item: ItemMenu } | undefined;
  for (const grupo of MENU) {
    for (const item of grupo.itens) {
      const casa =
        item.rota === '/' ? caminho === '/' : caminho === item.rota || caminho.startsWith(`${item.rota}/`);
      if (casa && (!melhor || item.rota.length > melhor.item.rota.length)) melhor = { grupo, item };
    }
  }
  return melhor;
}
