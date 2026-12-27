import { Anchor } from '@mantine/core';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { usePode } from '../../auth/permissoes';
import { segmento } from '../../api/caminho';
import type { FiltroListagem, OpcaoFiltro } from '../../componentes/listagem/Listagem';
import type { ColunaRelatorio } from '../../componentes/relatorio/Relatorio';
import { useLojaContexto } from '../../layout/lojaContexto';
import { diaOperacionalHoje, useFiltroTreino, useOpcoesLojas, useOpcoesOperadores } from '../vendas/comum';
import { ROTA_VENDAS } from '../vendas/Vendas';

/**
 * Filtros e peças comuns dos relatórios de venda (PR "Relatórios do dia a dia", REL-B1; ERP 3.5, 16; README do ERP ›
 * decisão 98), no formato do `FiltroListagem` da casca `<Relatorio>`, com os nomes da API (`relatorios-vendas.ts` do
 * shared): o **período** pelo dia operacional (`dataInicial`/`dataFinal`, padrão o mês corrente até hoje), as **lojas**
 * em multisseleção (`lojaIds`, as permitidas ao usuário; vazio = todas), a **loja de treino** (O10), o **caixa** (só com
 * uma loja: desabilitado com nenhuma ou várias, e o valor some), o **operador** e o **vendedor** da venda (com
 * `usuarios.ver`, como a listagem de Vendas, decisão 96), as **colunas de lucro** (só com `vendas.ver_lucro`) e o
 * **link da venda** (só com `vendas.ver`).
 */

/**
 * A frase da baixa interna nas notas dos relatórios de venda (F3-B52b; ERP 16, "Venda que conta"; README do ERP ›
 * decisão 124): a API tira a baixa interna de todos eles (o `VENDA_CONTA`), mesmo finalizada e com o pagamento aprovado.
 */
export const NOTA_BAIXA_INTERNA =
  'A baixa interna (a avaria ou o consumo lançados no caixa com a forma de baixa interna) não é venda e fica fora; a ' +
  'venda que mistura essa forma com outra conta.';

/** O período padrão: do primeiro dia do mês do dia operacional de hoje até hoje (D7). */
export function periodoPadrao(hoje: string = diaOperacionalHoje()): {
  dataInicial: string;
  dataFinal: string;
} {
  return { dataInicial: `${hoje.slice(0, 8)}01`, dataFinal: hoje };
}

/** Data inicial e final do dia operacional (o período obrigatório, até 366 dias pela API). */
export function filtroPeriodo(hoje: string = diaOperacionalHoje()): FiltroListagem[] {
  const padrao = periodoPadrao(hoje);
  return [
    {
      campo: 'dataInicial',
      rotulo: 'Data inicial (dia operacional)',
      tipo: 'data',
      padrao: padrao.dataInicial,
    },
    { campo: 'dataFinal', rotulo: 'Data final (dia operacional)', tipo: 'data', padrao: padrao.dataFinal },
  ];
}

/**
 * As lojas em multisseleção (`lojaIds=a,b`) entre as permitidas; vazio = todas as permitidas. O padrão é a loja de
 * contexto do cabeçalho (ERP 3.1), quando há uma.
 */
export function filtroLojas(opcoes: OpcaoFiltro[], lojaContexto: string | null = null): FiltroListagem {
  return {
    campo: 'lojaIds',
    rotulo: 'Lojas',
    tipo: 'multisselecao',
    placeholder: 'Todas as lojas',
    opcoes,
    ...(lojaContexto ? { padrao: lojaContexto } : {}),
  };
}

/** Quantas lojas o valor do filtro `lojaIds` escolhe. */
const lojasEscolhidas = (valores: Record<string, string>) =>
  (valores.lojaIds ?? '').split(',').filter(Boolean).length;

/** O número do caixa: só vale com exatamente uma loja (o número se repete entre as lojas; a API responde 422). */
export function filtroCaixa(): FiltroListagem {
  return {
    campo: 'numeroCaixa',
    rotulo: 'Caixa',
    tipo: 'numero',
    placeholder: 'Escolha uma loja só',
    desabilitado: (valores) => lojasEscolhidas(valores) !== 1,
  };
}

/** O operador do caixa (com `usuarios.ver`; sem a lista, o filtro não aparece). */
export function filtroOperador(operadores: OpcaoFiltro[] | null): FiltroListagem | null {
  return operadores
    ? { campo: 'operadorId', rotulo: 'Operador PDV', tipo: 'selecao', opcoes: operadores }
    : null;
}

/** O vendedor **da venda** (`vendas.vendedor_id`), com a mesma lista e a mesma regra do operador (decisão 96). */
export function filtroVendedor(operadores: OpcaoFiltro[] | null): FiltroListagem | null {
  return operadores ? { campo: 'vendedorId', rotulo: 'Vendedor', tipo: 'selecao', opcoes: operadores } : null;
}

/**
 * Os filtros comuns de um relatório de venda, na ordem da tela: período, lojas, caixa, operador e vendedor (quando o
 * relatório os usa e o usuário tem `usuarios.ver`) e a loja de treino (quando a empresa tem uma entre as lojas do
 * usuário). Cada relatório acrescenta os seus.
 */
export function useFiltrosVendas(
  opcoes: { caixa?: boolean; operador?: boolean; vendedor?: boolean } = {},
): FiltroListagem[] {
  const { caixa = true, operador = false, vendedor = false } = opcoes;
  const lojas = useOpcoesLojas();
  const { lojaId } = useLojaContexto();
  const treino = useFiltroTreino();
  const operadores = useOpcoesOperadores();
  const hoje = diaOperacionalHoje();
  return useMemo(() => {
    const filtros: FiltroListagem[] = [...filtroPeriodo(hoje), filtroLojas(lojas, lojaId)];
    if (caixa) filtros.push(filtroCaixa());
    const op = operador ? filtroOperador(operadores) : null;
    if (op) filtros.push(op);
    const vd = vendedor ? filtroVendedor(operadores) : null;
    if (vd) filtros.push(vd);
    if (treino) filtros.push(treino);
    return filtros;
  }, [hoje, lojas, lojaId, caixa, operador, vendedor, operadores, treino]);
}

/** As colunas de custo, lucro, lucro % e markup: só com `vendas.ver_lucro` (a API manda nulo sem ela). */
export function colunasLucro<T>(
  pode: (permissao: string) => boolean,
  colunas: ColunaRelatorio<T>[],
): ColunaRelatorio<T>[] {
  return pode('vendas.ver_lucro') ? colunas : [];
}

/** O número da venda com o link para o detalhe (`/vendas/:id`, ERP 15.4.1) só com `vendas.ver`; sem ela, só o texto. */
export function LinkVenda({ id, numero }: { id: string; numero: string }) {
  const pode = usePode();
  if (!pode('vendas.ver')) return <>{numero}</>;
  return (
    <Anchor component={Link} to={`${ROTA_VENDAS}/${segmento(id)}`} size="sm">
      {numero}
    </Anchor>
  );
}
