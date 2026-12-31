/**
 * As opções das telas de Contas a pagar e a receber (Fase 4, F4-B9; ERP 14.2, 14.3; README da API › decisão 316):
 * `GET /contas-pagar/opcoes` e `GET /contas-receber/opcoes`, com `contas_*.ver` (quem lança contas não precisa ver o
 * plano de contas, as formas de pagamento nem as contas correntes para escolher um deles). Só leitura.
 */
import {
  compararCodigosPlano,
  TIPO_PLANO_DA_CONTA,
  type NaturezaPlanoContas,
  type OpcoesContas,
  type TipoContaFinanceira,
  type TipoPlanoContas,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { lojaPermitida } from '../autorizacao/lojas.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { contaCorrenteVisivel } from './contas-servico.js';

/**
 * Os planos da árvore do tipo da conta e da de passivo (as sintéticas, para o filtro com os filhos, e as inativas, para
 * o filtro de um título antigo), na ordem dos códigos, com as lojas em que valem (`planos_contas_lojas` vivo; vazio =
 * todas). Quem não tem todas as lojas não recebe o plano restrito só às lojas dos outros (como nas opções das contas
 * correntes). As formas são todas as vivas da empresa (o filtro do receber mostra até as de consumo interno, dos títulos
 * migrados; o formulário oferece só as ativas fora do consumo interno). As contas correntes são as vivas que o usuário
 * vê (a da empresa, sem loja, só para quem vê todas as lojas), ativas e inativas (o filtro das baixas antigas).
 */
export async function opcoesContas(
  db: DbEmpresa,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
): Promise<OpcoesContas> {
  const { rows: planos } = await db.execute<{
    id: string;
    codigo: string;
    nome: string;
    tipo: TipoPlanoContas;
    natureza: NaturezaPlanoContas;
    pai_id: string | null;
    ativo: boolean;
    loja_ids: string[];
  }>(sql`
    select p.id, p.codigo, p.nome, p.tipo, p.natureza, p.pai_id, p.ativo,
           coalesce((select array_agg(pl.loja_id::text order by pl.loja_id)
                       from planos_contas_lojas pl
                       join lojas lj on lj.id = pl.loja_id and lj.excluido_em is null
                      where pl.plano_contas_id = p.id and pl.excluido_em is null), '{}') as loja_ids
      from planos_contas p
     where p.excluido_em is null and p.tipo in (${TIPO_PLANO_DA_CONTA[tipo]}, 'passivo')`);
  planos.sort((a, b) => compararCodigosPlano(a.codigo, b.codigo));
  const { rows: formas } = await db.execute<{
    id: string;
    descricao: string;
    tipo_forma: string;
    ativa: boolean;
  }>(sql`
    select id, descricao, tipo_forma, ativa from formas_pagamento
     where excluido_em is null
     order by lower(descricao), id`);
  const { rows: contas } = await db.execute<{
    id: string;
    descricao: string;
    loja_id: string | null;
    ativa: boolean;
  }>(sql`
    select id, descricao, loja_id, ativa from contas_correntes
     where excluido_em is null
     order by lower(descricao), id`);
  return {
    planos: planos
      .filter((p) => !p.loja_ids.length || p.loja_ids.some((l) => lojaPermitida(sessao, l)))
      .map((p) => ({
        id: p.id,
        codigo: p.codigo,
        nome: p.nome,
        tipo: p.tipo,
        natureza: p.natureza,
        paiId: p.pai_id,
        ativo: p.ativo,
        lojaIds: p.loja_ids,
      })),
    formas: formas.map((f) => ({
      id: f.id,
      descricao: f.descricao,
      tipoForma: f.tipo_forma,
      ativa: f.ativa,
    })),
    contasCorrentes: contas
      .filter((c) => contaCorrenteVisivel(sessao, c.loja_id))
      .map((c) => ({ id: c.id, descricao: c.descricao, lojaId: c.loja_id, ativa: c.ativa })),
  };
}
