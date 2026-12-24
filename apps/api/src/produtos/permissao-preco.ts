import type { SessaoErp } from '../auth/auth.service.js';
import { lerConfiguracao } from '../configuracoes/valores.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';

export const MENSAGEM_ALTERAR_PRECO = 'Alterar preço no ERP exige "Produtos: Alterar preço".';

/**
 * A sessão muda o preço cobrado pelo ERP? Com `geral.altera_preco_produto_erp` = Não, só quem tem
 * `produtos.alterar_preco` (README › decisões 68, 208 e 254). A mesma regra no cadastro do produto
 * (`garantirAlterarPreco`, que ainda separa o que é preço do que não é) e nas promoções (`promocoes.controller.ts`, em
 * que tudo é preço).
 */
export async function podeAlterarPreco(db: DbEmpresa, sessao: SessaoErp): Promise<boolean> {
  if (sessao.permissoes.has('produtos.alterar_preco')) return true;
  return (await lerConfiguracao<boolean>(db, 'geral.altera_preco_produto_erp')) !== false;
}
