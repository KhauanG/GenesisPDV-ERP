/**
 * O reprocessamento **retroativo** do financeiro, modo gerar (Fase 4, F4-B19; ERP 14.10; plano da Fase 4 › F4-B19;
 * README da API › decisão 327): o passado da loja (desde a Fase 1) ganha o financeiro que a integração online teria
 * gravado, pelos **mesmos geradores** do caixa e do ERP (F4-B15..B18), e só o que falta. A tarefa
 * `reprocessar_financeiro` ("Gerar o financeiro do passado", aba Financeiro de Configurações) e o
 * `db:reprocessar-financeiro` chamam `reprocessarFinanceiro` com o seu jeito de abrir a transação do lote.
 *
 * - **As fases, em ordem** (`FASES_RETROATIVO_FINANCEIRO`): as vendas finalizadas (caixa e ERP; a cancelada gera o
 *   original e, logo depois, na mesma transação, o estorno), a consolidação das sessões fechadas, as aberturas, os
 *   reforços e as sangrias, os cancelamentos de novo (o da venda quitada **por sessão** só estorna depois de a sessão
 *   consolidar), as devoluções pelo ERP (o dinheiro devolvido e o a prazo abatido), as trocas em dinheiro no caixa, os
 *   resgates de vale em dinheiro e as conferências (a revisão atual da quebra/sobra). As notas de entrada e os
 *   recebimentos de antes **não** entram (F4-Q7).
 * - **Idempotente**: cada gerador reconhece o que já existe pela chave de origem do núcleo (a conta, o movimento, a
 *   baixa), lê o estado de agora e grava só o que falta: rodar duas vezes não grava nada na segunda. A exceção é o a
 *   prazo abatido pela devolução do ERP (o abatimento não tem chave de origem): o retroativo abate só o que falta (o
 *   abatido da devolução menos a soma das parcelas que os registros dela já abateram) e grava o que abateu na auditoria
 *   da devolução (`editar`, `financeiro.abatimentos`), que o cancelamento da devolução também lê para desfazer.
 * - **Datas**: as de cada documento (o dia operacional da sessão, o da venda, o do cancelamento e o da devolução na
 *   loja), nunca o "hoje" de quem reprocessa; a forma e o plano, os do cadastro de agora (o que a loja corrigiu vale).
 * - **A recusa** (o cadastro que falta, o núcleo que recusa o dado) vira o `FINANCEIRO_PENDENTE` do documento, como no
 *   caixa, e não para o lote; a pendência que esta execução resolve fecha sozinha. O erro que não é de dado desfaz só
 *   o documento (savepoint) e entra em `erros`; o deadlock e o conflito de serialização repetem o lote inteiro.
 * - **Lotes** de `tamanhoLote` documentos (100), cada um numa transação curta com a 7300001 (a mesma ordem de travas
 *   do online: a 7300001, depois a sessão, o fechamento ou o movimento que o gerador trava), então um evento do caixa
 *   que chega no meio espera o lote e nunca duplica. O crédito das pessoas é refeito uma vez no fim de cada lote
 *   (`creditoAdiado`, como a importação das contas em aberto). O tempo de cada lote com a trava fica no resultado
 *   (`MedidorTravaVersao`).
 * - **A chave** `financeiro.integracao_ligada` tem de estar ligada (e não desliga mais, F4-B15b): desligada, nada.
 *
 * O "conferir" (F4-B19b) reusa as mesmas listas de documentos (`consultaDaFase`) e os mesmos geradores puros, sem
 * gravar.
 */
import {
  ALERTA_FINANCEIRO_PENDENTE,
  CHAVE_INTEGRACAO_LIGADA,
  contagemVaziaRetroativo,
  dec,
  decTexto,
  FASES_RETROATIVO_FINANCEIRO,
  type FaseRetroativoFinanceiro,
  type ResultadoRetroativoFinanceiro,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle, type NodePgClient } from 'drizzle-orm/node-postgres';
import { AuditoriaService, type OrigemAcao } from '../../auditoria/auditoria.service.js';
import { ErroApi } from '../../comum/erros.js';
import { diaNaLoja } from '../../comum/fuso.js';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import { erroDoDriver } from '../../database/erro-postgres.js';
import { MedidorTravaVersao } from '../../sync/aplicacao.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import { cortar } from '../comum.js';
import { recalcularCreditoPessoas } from '../credito-pessoas.js';
import { aplicarFinanceiroDaSessao, aplicarFinanceiroDoMovimento, fecharPendente } from './aplicar-caixa.js';
import {
  abaterAPrazoDaVenda,
  aplicarDevolucaoDaGaveta,
  aplicarEstornoDaVenda,
  aplicarSaidaDeDevolucao,
  chaveFinanceiroPendenteDevolucao,
  type ResultadoEstornoVenda,
  type ResultadoSaidaDeDevolucao,
} from './aplicar-estornos.js';
import { CHAVE_LANCA_QUEBRA_AUTOMATICA, aplicarQuebraSobra } from './aplicar-quebra-sobra.js';
import {
  aplicarFinanceiroDaVenda,
  chaveFinanceiroPendente,
  type ResultadoFinanceiroVenda,
} from './aplicar.js';
import { TIPOS_MOVIMENTO_CAIXA_FINANCEIRO } from './movimentos-caixa.js';

/** Documentos por lote (cada lote numa transação com a 7300001). */
export const DOCUMENTOS_POR_LOTE_RETROATIVO = 100;
/** Os erros guardados no resultado (os outros só contam). */
const ERROS_NO_RESULTADO = 50;
const LOCALIZACAO_DEVOLUCAO = 'Vendas › Devolução pelo ERP';

const minusculo = (v: string) => v.toLowerCase();
const dois = (n: number) => String(n).padStart(2, '0');

/** Abre a transação do lote com a 7300001 presa e devolve o que `fn` devolveu (repete no deadlock). */
export type ExecutorLoteRetroativo = <T>(fn: (tx: DbEmpresa) => Promise<T>) => Promise<T>;

export interface OpcoesRetroativo {
  /** A origem das linhas gravadas: o usuário que pediu a tarefa, ou `sistema` no comando. */
  origem: OrigemAcao;
  executarLote: ExecutorLoteRetroativo;
  /** Uma leitura fora do lote (a contagem do começo, a chave). */
  ler: <T>(fn: (db: DbEmpresa) => Promise<T>) => Promise<T>;
  tamanhoLote?: number;
  /** O progresso de 0 a 100 (a tarefa renova o sinal dela por aqui). */
  progresso?: (pct: number, mensagem: string) => Promise<void>;
}

/** O que aconteceu com um documento. */
type Situacao = 'gerado' | 'em_dia' | 'sem_financeiro' | 'pendente';
interface Aplicado {
  situacao: Situacao;
  /** Fechou um `FINANCEIRO_PENDENTE` aberto. */
  fechou: boolean;
}

interface Contexto {
  origem: OrigemAcao;
  creditoAdiado: Set<string>;
}

type Linha = Record<string, unknown> & { id: string };

// ---------------------------------------------------------------------------------------------------------------
// As listas de documentos (o "conferir" do F4-B19b reusa)

/**
 * A consulta dos documentos de uma fase, em ordem de id (o uuidv7 segue a ordem de criação), depois de `depoisDe`;
 * sem `limite`, todos (a contagem). Só lê.
 */
export function consultaDaFase(
  fase: FaseRetroativoFinanceiro,
  depoisDe: string | null,
  limite: number | null,
  opcoes: { quebraAutomatica: boolean },
): SQL {
  const pagina = (coluna: SQL) => sql`${depoisDe ? sql`and ${coluna} > ${depoisDe}` : sql``}
     order by ${coluna} ${limite ? sql`limit ${limite}` : sql``}`;
  switch (fase) {
    case 'vendas':
      // As finalizadas, canceladas ou não (o rascunho e a forma B em andamento não têm `finalizada_em`).
      return sql`
        select v.id, v.status from vendas v
         where v.finalizada_em is not null and v.dia_operacional is not null and v.excluido_em is null
           and v.status in ('finalizada', 'cancelada') ${pagina(sql`v.id`)}`;
    case 'sessoes':
      return sql`
        select s.id from sessoes_caixa s
         where s.status = 'fechada' and s.excluido_em is null ${pagina(sql`s.id`)}`;
    case 'movimentos':
      return sql`
        select m.id from movimentos_caixa m
         where m.tipo = any(${`{${TIPOS_MOVIMENTO_CAIXA_FINANCEIRO.join(',')}}`}::text[]) and m.excluido_em is null
           ${pagina(sql`m.id`)}`;
    case 'cancelamentos':
      // As do caixa (a do ERP é por venda: o estorno saiu junto com o original, na fase das vendas).
      return sql`
        select v.id from vendas v
         where v.status = 'cancelada' and v.finalizada_em is not null and v.dia_operacional is not null
           and v.sessao_caixa_id is not null and v.excluido_em is null ${pagina(sql`v.id`)}`;
    case 'devolucoes':
      return sql`
        select t.id, t.codigo, t.loja_id, t.venda_origem_id, t.resolucao,
               ${diaNaLoja(sql`t.ocorrida_em`, sql`t.loja_id`)}::text as dia,
               v.numero_exibicao,
               (select a.depois from auditoria a
                 where a.entidade = 'trocas' and a.registro_id = t.id and a.acao = 'criar'
                 order by a.ocorrido_em desc, a.id desc limit 1) as registro,
               -- O a prazo já abatido: a soma das parcelas de todos os registros (o criar do online e cada marcador
               -- editar do retroativo); a lista vazia (a venda ainda sem parcelas) não conta como abatida.
               (select coalesce(sum((e.item ->> 'valor')::numeric), 0)::text
                  from auditoria a
                 cross join lateral jsonb_array_elements(
                         case when jsonb_typeof(a.depois -> 'financeiro' -> 'abatimentos') = 'array'
                              then a.depois -> 'financeiro' -> 'abatimentos' else '[]'::jsonb end) as e(item)
                 where a.entidade = 'trocas' and a.registro_id = t.id and a.acao in ('criar', 'editar')) as ja_abatido,
               -- A saída do dinheiro já lançada (online ou numa execução anterior), em qualquer conta.
               exists (select 1 from movimentos_conta_corrente m
                        where m.origem = 'devolucao' and m.origem_id = t.id and m.natureza = 'saida') as saida_lancada
          from trocas t left join vendas v on v.id = t.venda_origem_id
         where t.origem = 'erp' and t.status = 'registrada' and t.excluido_em is null ${pagina(sql`t.id`)}`;
    case 'trocas':
      return sql`
        select t.id, t.codigo, t.numero_caixa, t.movimento_caixa_id from trocas t
         where t.origem = 'pdv' and t.resolucao = 'dinheiro' and t.movimento_caixa_id is not null
           and t.excluido_em is null ${pagina(sql`t.id`)}`;
    case 'resgates':
      // O `vale.utilizado` aplicado: só o payload liga o `movimento_vale` (o documento) à linha da gaveta.
      return sql`
        select e.id, e.payload -> 'movimentos_vale' -> 0 ->> 'id' as movimento_vale_id,
               e.payload -> 'movimentos_caixa' -> 0 ->> 'id' as movimento_caixa_id,
               e.payload -> 'movimentos_caixa' -> 0 ->> 'numero_caixa' as numero_caixa
          from eventos_recebidos e
         where e.tipo = 'vale.utilizado' and e.status = 'aplicado' ${pagina(sql`e.id`)}`;
    case 'conferencias':
      // Com a quebra automática, todo fechamento; sem ela, só o conferido (o resto não tem o que lançar).
      return sql`
        select f.id from fechamentos_caixa f
         where f.excluido_em is null
           ${
             opcoes.quebraAutomatica
               ? sql``
               : sql`and exists (select 1 from conferencias_caixa c
                                  where c.fechamento_id = f.id and c.excluido_em is null)`
           }
           ${pagina(sql`f.id`)}`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// O que cada resultado de gerador quer dizer

function daVenda(r: ResultadoFinanceiroVenda): Aplicado {
  if (r.situacao === 'desligada') return { situacao: 'sem_financeiro', fechou: false };
  if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
  const novo = r.contas.some((c) => c.criada) || r.religadas > 0 || r.baixas > 0;
  // Sem conta própria (a quitada consolidada na sessão): o financeiro dela sai na fase das sessões.
  return {
    situacao: novo ? 'gerado' : r.contas.length ? 'em_dia' : 'sem_financeiro',
    fechou: r.pendenteFechado,
  };
}

function doEstorno(r: ResultadoEstornoVenda): Aplicado {
  if (r.situacao === 'desligada') return { situacao: 'sem_financeiro', fechou: false };
  if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
  const novo = r.baixasEstornadas > 0 || r.contasCanceladas > 0 || r.contas.some((c) => c.criada);
  // Sem documento nenhum (a venda de antes sem original ainda, o `transferido`): nada a estornar agora.
  return {
    situacao: novo ? 'gerado' : r.contas.length ? 'em_dia' : 'sem_financeiro',
    fechou: r.pendenteFechado,
  };
}

function daSaida(r: ResultadoSaidaDeDevolucao): Aplicado {
  if (r.situacao === 'desligada' || r.situacao === 'nada')
    return { situacao: 'sem_financeiro', fechou: false };
  if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
  return { situacao: r.criado ? 'gerado' : 'em_dia', fechou: r.pendenteFechado };
}

const PESO: Record<Situacao, number> = { sem_financeiro: 0, em_dia: 1, gerado: 2, pendente: 3 };

/** Dois passos do mesmo documento (a venda e o estorno dela): o mais forte vale (a pendência, depois o gerado). */
function juntar(a: Aplicado, b: Aplicado): Aplicado {
  return {
    situacao: PESO[b.situacao] > PESO[a.situacao] ? b.situacao : a.situacao,
    fechou: a.fechou || b.fechou,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Cada documento

async function aplicarDocumento(
  tx: DbEmpresa,
  fase: FaseRetroativoFinanceiro,
  d: Linha,
  ctx: Contexto,
): Promise<Aplicado> {
  const { origem, creditoAdiado } = ctx;
  switch (fase) {
    case 'vendas': {
      const venda = daVenda(
        await aplicarFinanceiroDaVenda(tx, d.id, {
          canal: 'retroativo',
          origem,
          alertar: true,
          creditoAdiado,
        }),
      );
      // A venda de antes da integração cancelada depois: o original e o estorno juntos, nesta ordem.
      if (d.status !== 'cancelada') return venda;
      return juntar(
        venda,
        doEstorno(await aplicarEstornoDaVenda(tx, d.id, { canal: 'retroativo', origem, creditoAdiado })),
      );
    }
    case 'sessoes': {
      const r = await aplicarFinanceiroDaSessao(tx, d.id, { origem });
      if (r.situacao === 'desligada' || r.situacao === 'nada')
        return { situacao: 'sem_financeiro', fechou: false };
      if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
      return { situacao: r.contas.length ? 'gerado' : 'em_dia', fechou: r.pendenteFechado };
    }
    case 'movimentos': {
      const r = await aplicarFinanceiroDoMovimento(tx, d.id, { origem });
      if (r.situacao === 'desligada') return { situacao: 'sem_financeiro', fechou: false };
      if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
      if (r.situacao === 'nada') return { situacao: 'sem_financeiro', fechou: r.pendenteFechado };
      if (r.situacao === 'transferido')
        return { situacao: r.criada ? 'gerado' : 'em_dia', fechou: r.pendenteFechado };
      return {
        situacao: r.estornada ? 'gerado' : r.movimentoIds.length ? 'em_dia' : 'sem_financeiro',
        fechou: r.pendenteFechado,
      };
    }
    case 'cancelamentos':
      return doEstorno(await aplicarEstornoDaVenda(tx, d.id, { canal: 'retroativo', origem, creditoAdiado }));
    case 'devolucoes':
      return aplicarDevolucaoErp(tx, d, ctx);
    case 'trocas':
      return daSaida(
        await aplicarDevolucaoDaGaveta(
          tx,
          String(d.movimento_caixa_id),
          d.id,
          `Troca ${d.codigo ?? ''} devolvida em dinheiro no caixa ${dois(Number(d.numero_caixa))}`.slice(
            0,
            150,
          ),
          { origem },
        ),
      );
    case 'resgates': {
      const movimentoVale = typeof d.movimento_vale_id === 'string' ? d.movimento_vale_id : null;
      const movimentoCaixa = typeof d.movimento_caixa_id === 'string' ? d.movimento_caixa_id : null;
      if (!movimentoVale || !movimentoCaixa) return { situacao: 'sem_financeiro', fechou: false };
      return daSaida(
        await aplicarDevolucaoDaGaveta(
          tx,
          minusculo(movimentoCaixa),
          minusculo(movimentoVale),
          `Resgate de vale em dinheiro no caixa ${dois(Number(d.numero_caixa ?? 0))}`,
          { origem },
        ),
      );
    }
    case 'conferencias': {
      // A origem leva quem pediu (o `atualizado_por_id` da conferência, decisão 326); no comando, nulo.
      const r = await aplicarQuebraSobra(tx, d.id, { canal: 'retroativo', origem });
      if (r.situacao === 'desligada' || r.situacao === 'nada')
        return { situacao: 'sem_financeiro', fechou: false };
      if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
      const novo = r.contas.some((c) => c.criada) || r.estornadas.length > 0;
      return {
        situacao: novo ? 'gerado' : r.contas.length ? 'em_dia' : 'sem_financeiro',
        fechou: r.pendenteFechado,
      };
    }
  }
}

type RegistroDevolucao = {
  valor_a_devolver?: string;
  valor_a_prazo_abatido?: string;
  financeiro?: { conta_corrente_devolucao_id?: string };
  pendente_fase_4?: {
    forma?: string | null;
    valor?: string | null;
    conta_corrente_devolucao_id?: string;
    a_prazo_abatido?: string;
  };
} | null;

/**
 * A devolução pelo ERP de antes da integração (F4-B17, o que o `devolverVendaPeloErp` gravaria): o dinheiro devolvido
 * sai da conta escolhida na hora (a do registro da devolução; sem ela, a padrão) no dia da devolução, e o a prazo
 * abatido reduz as parcelas em aberto da venda. O que a devolução fez está no registro dela (`pendente_fase_4`, com a
 * integração desligada; `financeiro`, com ela ligada).
 *
 * - **A saída já lançada** (online ou numa execução anterior) fica como está, na conta em que saiu: a conta padrão é
 *   a de agora (o destino da sangria pode ter mudado), e relançar por ela daria o `FINANCEIRO_DIVERGENTE` de um
 *   dinheiro que já saiu.
 * - **O a prazo abatido** só conta o que os registros abateram de fato (a soma das parcelas do `criar` e dos marcadores
 *   `editar`, `ja_abatido`): a devolução online de uma venda ainda sem as parcelas (a de antes da integração, antes de
 *   o retroativo gerá-las) grava a lista vazia, e o retroativo abate depois o que falta. O marcador só é gravado quando
 *   alguma parcela foi abatida.
 */
async function aplicarDevolucaoErp(tx: DbEmpresa, d: Linha, ctx: Contexto): Promise<Aplicado> {
  const registro = d.registro as RegistroDevolucao;
  if (!registro)
    throw new Error(`A devolução ${String(d.codigo ?? d.id)} não tem o registro da auditoria (criar).`);
  const vendaId = typeof d.venda_origem_id === 'string' ? minusculo(d.venda_origem_id) : null;
  const numero = typeof d.numero_exibicao === 'string' ? d.numero_exibicao : '';
  const lojaId = String(d.loja_id);
  let resultado: Aplicado = { situacao: 'sem_financeiro', fechou: false };

  const valor = registro.valor_a_devolver ?? registro.pendente_fase_4?.valor ?? null;
  if (d.resolucao === 'dinheiro' && valor && dec(valor).gt(0)) {
    resultado =
      d.saida_lancada === true
        ? {
            situacao: 'em_dia',
            fechou: await fecharPendente(
              tx,
              chaveFinanceiroPendenteDevolucao(d.id),
              'A devolução em dinheiro foi lançada na conta corrente.',
            ),
          }
        : daSaida(
            await aplicarSaidaDeDevolucao(
              tx,
              {
                origemId: d.id,
                lojaId,
                valor,
                dia: String(d.dia),
                descricao: cortar(`Devolução ${d.codigo ?? ''} da venda ${numero} (ERP)`, 150),
                de: 'cofre',
                contaCorrenteId:
                  registro.financeiro?.conta_corrente_devolucao_id ??
                  registro.pendente_fase_4?.conta_corrente_devolucao_id ??
                  null,
                ...(vendaId ? { alertarNaVenda: { vendaId, numeroExibicao: numero } } : {}),
              },
              { origem: ctx.origem },
            ),
          );
  }

  const abatido = registro.valor_a_prazo_abatido ?? registro.pendente_fase_4?.a_prazo_abatido ?? null;
  const falta = abatido ? dec(abatido).minus(dec(String(d.ja_abatido ?? '0'))) : dec(0);
  if (!vendaId || !falta.gt(0)) return resultado;
  // A venda com o financeiro pendente ainda não tem as parcelas: abate na execução depois de corrigido o cadastro.
  const { rows } = await tx.execute<{ pendente: boolean }>(sql`
    select exists (select 1 from alertas a
                    where a.tipo = ${ALERTA_FINANCEIRO_PENDENTE} and a.resolvido_em is null and a.excluido_em is null
                      and a.chave_deduplicacao = ${chaveFinanceiroPendente(vendaId)}) as pendente`);
  if (rows[0]?.pendente) return juntar(resultado, { situacao: 'pendente', fechou: false });
  const abatimento = await abaterAPrazoDaVenda(
    tx,
    vendaId,
    decTexto(falta, 2),
    cortar(`Abatida pela devolução ${d.codigo ?? ''} da venda ${numero}`, 255),
  );
  if (!abatimento) return resultado;
  if (!abatimento.abatimentos.length) {
    // Nada em aberto: sem a conta a prazo da venda (o financeiro dela deu erro nesta execução, ou ainda não saiu), a
    // devolução espera a próxima execução, sem marcador; com ela, as parcelas já foram pagas (o que sobra é da
    // conferência, como no online).
    const { rows: contas } = await tx.execute<{ tem: boolean }>(sql`
      select exists (select 1 from contas_financeiras c join formas_pagamento f on f.id = c.forma_pagamento_id
                      where c.origem = 'venda' and c.venda_id = ${vendaId} and c.tipo = 'receber'
                        and c.excluido_em is null and (f.a_prazo or f.credito_funcionario or f.e_boleto)) as tem`);
    return juntar(resultado, { situacao: contas[0]?.tem ? 'em_dia' : 'pendente', fechou: false });
  }
  // O registro do abatimento (não tem chave de origem): a próxima execução abate só o que ainda faltar, e o
  // cancelamento da devolução desfaz por ele (junto com o do online).
  await new AuditoriaService().registrar(tx, ctx.origem, {
    acao: 'editar',
    entidade: 'trocas',
    registroId: d.id,
    localizacao: LOCALIZACAO_DEVOLUCAO,
    lojaId,
    descricao: cortar(
      `Devolução ${d.codigo ?? ''} da venda ${numero}: o a prazo abatido lançado no financeiro pelo reprocessamento`,
      255,
    ),
    depois: {
      retroativo: true,
      financeiro: {
        abatimentos: abatimento.abatimentos,
        ...(dec(abatimento.restante).gt(0) ? { a_prazo_nao_abatido: abatimento.restante } : {}),
      },
    },
  });
  return juntar(resultado, { situacao: 'gerado', fechou: false });
}

// ---------------------------------------------------------------------------------------------------------------
// O percurso

/** O deadlock e o conflito de serialização repetem o lote inteiro (não cabem no savepoint de um documento). */
const repetivel = (e: unknown) => {
  const codigo = erroDoDriver(e).code;
  return codigo === '40P01' || codigo === '40001';
};

const mensagemErro = (e: unknown) => cortar(e instanceof Error ? e.message : String(e), 500);

/** Gera o financeiro do passado (ver o cabeçalho). */
export async function reprocessarFinanceiro(
  opcoes: OpcoesRetroativo,
): Promise<ResultadoRetroativoFinanceiro> {
  const inicio = Date.now();
  const tamanho = Math.max(1, opcoes.tamanhoLote ?? DOCUMENTOS_POR_LOTE_RETROATIVO);
  const { ligada, quebraAutomatica } = await opcoes.ler(async (db) => ({
    ligada: (await lerConfiguracao<boolean>(db, CHAVE_INTEGRACAO_LIGADA)) === true,
    quebraAutomatica: (await lerConfiguracao<boolean>(db, CHAVE_LANCA_QUEBRA_AUTOMATICA)) === true,
  }));
  if (!ligada)
    throw new ErroApi(
      'REGRA_NEGOCIO',
      'A integração automática do financeiro está desligada: ligue-a em Configurações › Financeiro antes de gerar o ' +
        'financeiro do passado.',
      { detalhes: { codigo: 'integracao_desligada' } },
    );
  const totais = await opcoes.ler(async (db) => {
    const t = {} as Record<FaseRetroativoFinanceiro, number>;
    for (const fase of FASES_RETROATIVO_FINANCEIRO) {
      const { rows } = await db.execute<{ n: string }>(
        sql`select count(*)::bigint as n from (${consultaDaFase(fase, null, null, { quebraAutomatica })}) as x`,
      );
      t[fase] = Number(rows[0]?.n ?? 0);
    }
    return t;
  });
  const total = Object.values(totais).reduce((s, n) => s + n, 0);

  const resultado: ResultadoRetroativoFinanceiro = {
    modo: 'gerar',
    fases: contagemVaziaRetroativo(),
    pendentesFechados: 0,
    lotes: 0,
    pessoasRecalculadas: 0,
    trava: { p50: null, p95: null, maximo: null },
    duracaoMs: 0,
    erros: [],
  };
  const medidor = new MedidorTravaVersao(10_000);
  let feitos = 0;
  for (const fase of FASES_RETROATIVO_FINANCEIRO) {
    let depoisDe: string | null = null;
    for (;;) {
      // Tudo o que o lote decide fica dentro da tentativa: a transação repetida (deadlock) começa do zero.
      const lote = await opcoes.executarLote(async (tx) => {
        const comeco = performance.now();
        const ctx: Contexto = { origem: opcoes.origem, creditoAdiado: new Set() };
        const { rows } = await tx.execute<Linha>(
          consultaDaFase(fase, depoisDe, tamanho, { quebraAutomatica }),
        );
        const aplicados: Array<Aplicado | { erro: string; id: string }> = [];
        for (const d of rows) {
          await tx.execute(sql.raw('savepoint retroativo_documento'));
          try {
            aplicados.push(await aplicarDocumento(tx, fase, d, ctx));
            await tx.execute(sql.raw('release savepoint retroativo_documento'));
          } catch (e) {
            if (repetivel(e)) throw e;
            await tx.execute(sql.raw('rollback to savepoint retroativo_documento'));
            aplicados.push({ erro: mensagemErro(e), id: d.id });
          }
        }
        await recalcularCreditoPessoas(tx, [...ctx.creditoAdiado]);
        return {
          aplicados,
          ultimo: rows.length ? rows[rows.length - 1]!.id : null,
          pessoas: ctx.creditoAdiado.size,
          ms: performance.now() - comeco,
        };
      });
      resultado.lotes++;
      medidor.registrar(lote.ms);
      resultado.pessoasRecalculadas += lote.pessoas;
      const c = resultado.fases[fase];
      for (const a of lote.aplicados) {
        c.documentos++;
        if ('erro' in a) {
          c.erros++;
          if (resultado.erros.length < ERROS_NO_RESULTADO)
            resultado.erros.push({ fase, documentoId: a.id, mensagem: a.erro });
          continue;
        }
        if (a.fechou) resultado.pendentesFechados++;
        if (a.situacao === 'gerado') c.gerados++;
        else if (a.situacao === 'em_dia') c.emDia++;
        else if (a.situacao === 'pendente') c.pendentes++;
        else c.semFinanceiro++;
      }
      feitos += lote.aplicados.length;
      if (opcoes.progresso && total)
        await opcoes.progresso(
          Math.min(99, (feitos / total) * 100),
          `${feitos.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')} documentos`,
        );
      if (!lote.ultimo || lote.aplicados.length < tamanho) break;
      depoisDe = lote.ultimo;
    }
  }
  const r = medidor.resumo();
  const arred = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);
  resultado.trava = { p50: arred(r.p50), p95: arred(r.p95), maximo: arred(r.maximo) };
  resultado.duracaoMs = Date.now() - inicio;
  return resultado;
}

/** A conexão própria do comando (o `pg.Client` da role dona), pelo que o executor usa dela. */
interface ClienteDoComando {
  query(texto: string): Promise<unknown>;
}

/**
 * O lote do comando (`db:reprocessar-financeiro`): a conexão da role dona, `begin`, a 7300001, o lote e o `commit`
 * (repete o deadlock e o conflito de serialização até 3 vezes, como a transação da API).
 */
export function executorLoteDoCliente(cliente: ClienteDoComando): ExecutorLoteRetroativo {
  return async <T>(fn: (tx: DbEmpresa) => Promise<T>): Promise<T> => {
    for (let tentativa = 1; ; tentativa++) {
      await cliente.query('begin');
      try {
        await cliente.query('select fn_trava_versao()');
        const r = await fn(drizzle(cliente as unknown as NodePgClient) as unknown as DbEmpresa);
        await cliente.query('commit');
        return r;
      } catch (e) {
        await cliente.query('rollback').catch(() => undefined);
        if (!repetivel(e) || tentativa > 3) throw e;
      }
    }
  };
}
