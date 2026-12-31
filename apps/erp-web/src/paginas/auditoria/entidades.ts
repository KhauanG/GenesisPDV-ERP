import { segmento } from '../../api/caminho';
import { query } from '../../api/http';

export const ROTA_AUDITORIA = '/auditoria';

/**
 * O link "Abrir na Auditoria" do `Historico` dos formulários: a tela filtrada pelo registro e pela entidade (o
 * histórico inteiro, sem o período).
 */
export const rotaAuditoriaDoRegistro = (entidade: string, registroId: string) =>
  `${ROTA_AUDITORIA}${query({ entidade, registro_id: registroId })}`;

/**
 * As entidades da auditoria que têm formulário (ou detalhe) no ERP: a rota do registro e a permissão de abri-la (a
 * mesma do `rotas.tsx`). O link "Registro" da tela de Auditoria (ERP 17.3) só aparece nestas e com a permissão; as
 * outras (o caixa, as sessões, as tabelas sem tela) mostram o id sem link. Com `algumaDe`, basta uma das permissões
 * (a conta financeira, que é de pagar ou de receber). O rótulo vem do shared
 * (`ROTULOS_ENTIDADE_AUDITORIA`), o mesmo do Excel.
 */
export const FORMULARIOS_AUDITORIA: Readonly<
  Record<string, { rota: string; permissao: string; algumaDe?: readonly string[] }>
> = {
  produtos: { rota: '/produtos', permissao: 'produtos.ver' },
  pessoas: { rota: '/pessoas', permissao: 'pessoas.ver' },
  usuarios: { rota: '/cadastros/usuarios', permissao: 'usuarios.ver' },
  lojas: { rota: '/cadastros/lojas', permissao: 'lojas.ver' },
  perfis: { rota: '/cadastros/perfis', permissao: 'perfis.ver' },
  formas_pagamento: { rota: '/cadastros/formas-pagamento', permissao: 'formas_pagamento.ver' },
  terminais: { rota: '/cadastros/pdvs', permissao: 'terminais.ver' },
  marcas: { rota: '/produtos/marcas', permissao: 'marcas.ver' },
  grupos_preco_quantidade: { rota: '/produtos/grupos-preco', permissao: 'grupos_preco.ver' },
  promocoes: { rota: '/produtos/promocoes', permissao: 'promocoes.ver' },
  restricoes_horario_venda: { rota: '/produtos/restricoes-horario', permissao: 'restricoes_horario.ver' },
  estoques: { rota: '/estoque/locais', permissao: 'estoques.ver' },
  tipos_estoque: { rota: '/estoque/tipos', permissao: 'tipos_estoque.ver' },
  acertos_estoque: { rota: '/estoque/acertos', permissao: 'estoque_acertos.ver' },
  recebimentos: { rota: '/estoque/recebimentos', permissao: 'recebimentos.ver' },
  transferencias_estoque: { rota: '/estoque/transferencias', permissao: 'transferencias.ver' },
  notas_entrada: { rota: '/estoque/notas-entrada', permissao: 'notas_entrada.ver' },
  vendas: { rota: '/vendas', permissao: 'vendas.ver' },
  // A trilha da venda gravada pelo caixa (suspensa, recuperada, desconto no total...): o registro é o id da venda.
  venda: { rota: '/vendas', permissao: 'vendas.ver' },
  // F3-B50: o vale (ERP 15.4.4) e a troca (a página própria, aberta também do bloco "Trocas" da venda).
  vales: { rota: '/vendas/vales', permissao: 'vendas.ver' },
  trocas: { rota: '/vendas/trocas', permissao: 'vendas.ver' },
  // F3-B61: o orçamento (ERP 15.1), o do ERP e o salvo no caixa (o registro é o id do orçamento).
  orcamentos: { rota: '/vendas/orcamentos', permissao: 'orcamentos.ver' },
  // F4-B4: a conta do plano de contas abre o painel dela na árvore (ERP 14.8).
  planos_contas: { rota: '/financeiro/plano-contas', permissao: 'plano_contas.ver' },
  // F4-B5: a conta corrente (ERP 14.7). O movimento (`movimentos_conta_corrente`: o lançamento manual, a transferência)
  // não tem tela própria: aparece no extrato da conta, e na Auditoria sem link.
  contas_correntes: { rota: '/financeiro/contas-correntes', permissao: 'contas_correntes.ver' },
  // F4-B9: a conta a pagar ou a receber (a trilha da conta, das parcelas e das baixas é toda no registro da conta). O
  // tipo não vem no registro: a rota acha o tipo e abre o formulário; vale a permissão de ver qualquer um dos dois.
  contas_financeiras: {
    rota: '/financeiro/contas',
    permissao: 'contas_pagar.ver',
    algumaDe: ['contas_pagar.ver', 'contas_receber.ver'],
  },
  // O detalhe do fechamento é pela sessão de caixa (15.5).
  sessoes_caixa: { rota: '/financeiro/fechamentos-caixa', permissao: 'fechamentos_caixa.ver' },
};

/** A rota do formulário do registro, ou `null` (entidade sem tela, sem registro ou sem a permissão de abrir). */
export function rotaDoRegistro(
  entidade: string,
  registroId: string | null,
  pode: (permissao: string) => boolean,
): string | null {
  const destino = FORMULARIOS_AUDITORIA[entidade];
  if (!destino || !registroId || !(destino.algumaDe ?? [destino.permissao]).some(pode)) return null;
  return `${destino.rota}/${segmento(registroId)}`;
}
