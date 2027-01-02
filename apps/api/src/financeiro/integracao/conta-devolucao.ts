/**
 * A conta corrente de onde sai o dinheiro devolvido pelo escritório (F4-B17; ERP 14.10 e 15.4.3; README da API ›
 * decisão 325): o `dinheiro_cofre` do cancelamento pelo ERP e a resolução `dinheiro` da devolução pelo ERP. O modal
 * oferece as contas correntes ativas que o usuário vê, da loja da venda ou da empresa (D311, a regra da baixa), com a
 * padrão marcada (a de destino da sangria da loja, senão a "Caixa – loja", `lerContaDoCofre`); sem escolha, vale a
 * padrão. Com `financeiro.integracao_ligada` desligada, nada a oferecer (o dinheiro só fica registrado).
 */
import { CHAVE_INTEGRACAO_LIGADA, contaCorrenteValeNaLoja, type ContaDevolucaoOpcao } from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { SessaoErp } from '../../auth/auth.service.js';
import { ErroApi } from '../../comum/erros.js';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import { contaCorrenteVisivel } from '../contas-servico.js';
import { lerContaDoCofre } from './aplicar-estornos.js';

const ligada = async (db: DbEmpresa) =>
  (await lerConfiguracao<boolean>(db, CHAVE_INTEGRACAO_LIGADA)) === true;

/** As contas que o modal oferece e a padrão (quando está entre elas); vazias com a chave desligada. */
export async function contasDaDevolucao(
  db: DbEmpresa,
  sessao: SessaoErp,
  lojaId: string,
): Promise<{ contasDevolucao: ContaDevolucaoOpcao[]; contaDevolucaoPadraoId: string | null }> {
  if (!(await ligada(db))) return { contasDevolucao: [], contaDevolucaoPadraoId: null };
  const { rows } = await db.execute<{ id: string; descricao: string; loja_id: string | null }>(sql`
    select id, descricao, loja_id from contas_correntes
     where excluido_em is null and ativa and (loja_id is null or loja_id = ${lojaId})
     order by descricao, id`);
  const contas = rows
    .filter((c) => contaCorrenteVisivel(sessao, c.loja_id))
    .map((c) => ({ id: c.id, descricao: c.descricao }));
  const padrao = await lerContaDoCofre(db, lojaId);
  return {
    contasDevolucao: contas,
    contaDevolucaoPadraoId: padrao && contas.some((c) => c.id === padrao.id) ? padrao.id : null,
  };
}

/**
 * Confere a conta escolhida no modal (antes de gravar): existe, está ativa, o usuário a vê e é da loja da venda ou da
 * empresa (D311: `CONTA_CORRENTE_OUTRA_LOJA`). Devolve o id em minúsculas, ou `null` sem escolha (vale a padrão).
 */
export async function conferirContaDaDevolucao(
  tx: DbEmpresa,
  sessao: SessaoErp,
  lojaId: string,
  contaCorrenteId: string | null | undefined,
): Promise<string | null> {
  if (!contaCorrenteId) return null;
  const { rows } = await tx.execute<{
    id: string;
    loja_id: string | null;
    descricao: string;
    ativa: boolean;
  }>(
    sql`select id, loja_id, descricao, ativa from contas_correntes
         where id = ${contaCorrenteId.toLowerCase()} and excluido_em is null`,
  );
  const cc = rows[0];
  if (!cc)
    throw new ErroApi('VALIDACAO', 'A conta corrente escolhida para a devolução não existe.', {
      campos: { contaCorrenteDevolucaoId: ['Conta corrente inexistente'] },
    });
  if (!contaCorrenteVisivel(sessao, cc.loja_id))
    throw ErroApi.semPermissao('Você não tem acesso à conta corrente escolhida.');
  if (!contaCorrenteValeNaLoja({ lojaId: cc.loja_id }, lojaId))
    throw new ErroApi(
      'REGRA_NEGOCIO',
      `A conta corrente ${cc.descricao} é de outra loja: escolha uma da loja da venda ou da empresa.`,
      {
        detalhes: { codigo: 'CONTA_CORRENTE_OUTRA_LOJA' },
        campos: { contaCorrenteDevolucaoId: ['A conta corrente é de outra loja'] },
      },
    );
  if (!cc.ativa)
    throw new ErroApi('VALIDACAO', `A conta corrente ${cc.descricao} está inativa.`, {
      campos: { contaCorrenteDevolucaoId: ['A conta corrente está inativa'] },
    });
  return cc.id;
}
